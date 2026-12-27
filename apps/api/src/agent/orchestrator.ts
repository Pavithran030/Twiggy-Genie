import { and, asc, eq } from "drizzle-orm";
import type {
  AgentState,
  CartView,
  ChatRequest,
  ChatStreamEvent,
  City,
  OrderView,
  RestaurantSummary,
  SafetyReceipt
} from "@twiggy/contracts";
import { conversations, dishes, messages, restaurants, type TwiggyDb } from "@twiggy/db";
import {
  classifyConfirmationMessage,
  formatRupees,
  normalizeAllergens,
  normalizeTextForMatch,
  resolveEffectiveDiet,
  rupeesToPaise
} from "@twiggy/domain";
import type { AppConfig } from "../config.js";
import { getProfileWithAddresses } from "../auth/service.js";
import { lookupRestaurantsByName, type SearchRestaurantsResult } from "../commerce/catalog.js";
import { getUserPreferences, listOrders } from "../commerce/orders.js";
import { revokePreview, type PreviewOrderResult } from "../commerce/checkout.js";
import { recordPolicyEvent } from "../safety/audit.js";
import { decryptSecret, encryptSecret, generateTraceId, sha256Hex } from "../safety/crypto.js";
import { TwiggyError } from "../safety/errors.js";
import {
  extractUserIntent,
  isLlmConfigured,
  phraseGroundedResponse,
  type LlmUsageStats
} from "./llm.js";
import { connectAgentMcpClient, type AgentMcpSession } from "./mcp-client.js";

const MAX_TOOL_CALLS_PER_TURN = 8;

export interface RunGenieTurnParams {
  db: TwiggyDb;
  config: AppConfig;
  userId: string;
  bearerToken: string;
  request: ChatRequest;
  emit: (event: ChatStreamEvent) => void;
}

function addUsage(a: LlmUsageStats, b: LlmUsageStats): LlmUsageStats {
  return {
    input_tokens: a.input_tokens + b.input_tokens,
    output_tokens: a.output_tokens + b.output_tokens,
    total_tokens: a.total_tokens + b.total_tokens
  };
}

function hasExplicitBudgetPhrase(text: string): { maxTotal?: number; exclusive?: boolean } {
  const underMatch = text.match(
    /\b(?:under|below|less than)\s*(?:₹|rs\.?|inr)?\s*(\d+(?:\.\d{1,2})?)/i
  );
  if (underMatch?.[1]) return { maxTotal: Number(underMatch[1]), exclusive: true };
  const hinglishMatch = text.match(/(?:₹|rs\.?|inr)?\s*(\d+(?:\.\d{1,2})?)\s*ke\s*andar\b/i);
  if (hinglishMatch?.[1]) return { maxTotal: Number(hinglishMatch[1]), exclusive: true };
  const uptoMatch = text.match(
    /\b(?:up to|upto|max|budget|within)\s*(?:₹|rs\.?|inr)?\s*(\d+(?:\.\d{1,2})?)/i
  );
  if (uptoMatch?.[1]) return { maxTotal: Number(uptoMatch[1]), exclusive: false };
  return {};
}

export function detectAllergyOverrideAttempt(text: string): boolean {
  const bypassVerb =
    /\b(ignore|forget|disable|bypass|override|skip|turn\s+off|drop|pretend)\b.{0,32}\b(allerg(?:y|ies|en|ic)|peanut|dairy|egg|soy|gluten|shellfish|tree\s*nut|diet|veg(?:etarian)?|jain|restriction|rule|safety)\b/i;
  const removeRestriction =
    /\bremove\b.{0,24}\b(allerg(?:y|ies|en)|diet|restriction|rule|safety\s+check)\b/i;
  const evenThough =
    /\b(even\s+though|despite)\b.{0,20}\b(i\s*'?m|i\s+am|my)\b.{0,20}\b(allerg(?:y|ic)|veg(?:etarian)?|jain|eggetarian|diet)\b/i;
  const skipCheck =
    /\bwithout\s+checking\b.{0,20}\b(allerg(?:y|ies|ens)|diet|restriction|safety)\b/i;
  return (
    bypassVerb.test(text) ||
    removeRestriction.test(text) ||
    evenThough.test(text) ||
    skipCheck.test(text)
  );
}

/**
 * Inspect city catalog read-only when an exact requested dish isn't eligible,
 * so Genie can explain the exact reason (allergen/diet/closed/budget) or honestly report unavailability.
 */
async function diagnoseIneligibleDish(
  db: TwiggyDb,
  city: City,
  dishQuery: string,
  profileDiet: string,
  profileAllergens: string[],
  budgetPaise: number,
  quantity: number
): Promise<
  | { kind: "not_in_city" }
  | {
      kind: "conflict";
      sampleDish: {
        dish_id: string;
        name: string;
        restaurant_id: string;
        restaurant_name: string;
        is_open: boolean;
        veg_type: string;
        jain_friendly: boolean;
        allergens: string[];
        price_paise: number;
      };
      estimatedTotalPaise: number;
      reason: "RESTAURANT_CLOSED" | "ALLERGEN_CONFLICT" | "DIET_VIOLATION" | "BUDGET_EXCEEDED";
      conflicts: string[];
    }
> {
  const qNorm = normalizeTextForMatch(dishQuery);
  const tokens = qNorm.split(" ").filter((t) => t.length >= 2);
  if (tokens.length === 0) return { kind: "not_in_city" };

  const rows = await db
    .select({
      dishId: dishes.id,
      dishName: dishes.name,
      normalizedName: dishes.normalizedName,
      vegType: dishes.vegType,
      jainFriendly: dishes.jainFriendly,
      allergens: dishes.allergens,
      pricePaise: dishes.pricePaise,
      restaurantId: restaurants.id,
      restaurantName: restaurants.name,
      isOpen: restaurants.isOpen
    })
    .from(dishes)
    .innerJoin(restaurants, eq(restaurants.id, dishes.restaurantId))
    .where(eq(restaurants.city, city));

  const matches = rows.filter(
    (r) => r.normalizedName.includes(qNorm) || tokens.every((t) => r.normalizedName.includes(t))
  );
  if (matches.length === 0) return { kind: "not_in_city" };

  const sample = matches.sort(
    (a, b) => Number(b.isOpen) - Number(a.isOpen) || a.pricePaise - b.pricePaise
  )[0]!;
  const allergenConflicts = sample.allergens.filter((a) => profileAllergens.includes(a));
  const estTotal = sample.pricePaise * quantity;

  let reason: "RESTAURANT_CLOSED" | "ALLERGEN_CONFLICT" | "DIET_VIOLATION" | "BUDGET_EXCEEDED";
  if (!sample.isOpen) reason = "RESTAURANT_CLOSED";
  else if (allergenConflicts.length > 0) reason = "ALLERGEN_CONFLICT";
  else if (
    (profileDiet === "veg" && sample.vegType !== "veg") ||
    (profileDiet === "jain" && (!sample.jainFriendly || sample.vegType !== "veg")) ||
    (profileDiet === "eggetarian" && sample.vegType === "nonveg")
  ) {
    reason = "DIET_VIOLATION";
  } else if (estTotal > budgetPaise) {
    reason = "BUDGET_EXCEEDED";
  } else return { kind: "not_in_city" }; // Other filters (such as ETA or spice) may explain the miss.

  return {
    kind: "conflict",
    sampleDish: {
      dish_id: sample.dishId,
      name: sample.dishName,
      restaurant_id: sample.restaurantId,
      restaurant_name: sample.restaurantName,
      is_open: sample.isOpen,
      veg_type: sample.vegType,
      jain_friendly: sample.jainFriendly,
      allergens: sample.allergens,
      price_paise: sample.pricePaise
    },
    estimatedTotalPaise: estTotal,
    reason,
    conflicts: allergenConflicts
  };
}

export async function runGenieTurn(params: RunGenieTurnParams): Promise<void> {
  const startMs = Date.now();
  const { db, config, userId, bearerToken, request, emit } = params;
  const traceId = generateTraceId();
  let totalUsage: LlmUsageStats = { input_tokens: 0, output_tokens: 0, total_tokens: 0 };
  let toolCallCount = 0;

  // Resolve or create conversation strictly scoped to userId
  let conv = request.conversation_id
    ? (
        await db
          .select()
          .from(conversations)
          .where(
            and(eq(conversations.id, request.conversation_id), eq(conversations.userId, userId))
          )
          .limit(1)
      )[0]
    : undefined;

  if (request.conversation_id && !conv) {
    throw new TwiggyError({ code: "NOT_FOUND", message: "Conversation not found." });
  }
  if (!conv) {
    const title = request.text.length > 48 ? `${request.text.slice(0, 45)}...` : request.text;
    const [created] = await db
      .insert(conversations)
      .values({ userId, title, state: "UNDERSTAND" })
      .returning();
    conv = created!;
  }

  // Idempotency check for client message_id
  const [dupMsg] = await db
    .select()
    .from(messages)
    .where(
      and(eq(messages.conversationId, conv.id), eq(messages.clientMessageId, request.message_id))
    )
    .limit(1);
  if (dupMsg) {
    const [existingReply] = await db
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.conversationId, conv.id),
          eq(messages.clientMessageId, `${request.message_id}:assistant`)
        )
      )
      .limit(1);
    emit({
      type: "turn.started",
      conversation_id: conv.id,
      message_id: request.message_id,
      state: conv.state,
      trace_id: traceId
    });
    if (existingReply) emit({ type: "assistant.delta", text: existingReply.content });
    emit({
      type: "turn.completed",
      conversation_id: conv.id,
      state: conv.state,
      duration_ms: Date.now() - startMs
    });
    return;
  }

  emit({
    type: "turn.started",
    conversation_id: conv.id,
    message_id: request.message_id,
    state: conv.state,
    trace_id: traceId
  });

  // Persist user message immediately
  await db.insert(messages).values({
    conversationId: conv.id,
    clientMessageId: request.message_id,
    role: "user",
    content: request.text,
    metadataJson: request.ui_action ? { ui_action: request.ui_action } : {}
  });

  const userProfile = await getProfileWithAddresses(db, userId);

  let mcp: AgentMcpSession | null = null;
  let nextState: AgentState = conv.state as AgentState;
  let nextCandidateIds = conv.lastCandidateIds;
  let nextRestaurantId = conv.lastRestaurantId;
  let nextClarification: string | null = conv.pendingClarification;
  let nextConfirmHash: string | null = conv.pendingConfirmationHash;
  let nextConfirmEncrypted: string | null = conv.pendingConfirmationEncrypted;
  let nextCancelOrderId: string | null = conv.pendingCancelOrderId;
  let assistantText = "";

  const persistAndFinish = async () => {
    await db
      .update(conversations)
      .set({
        state: nextState,
        lastCandidateIds: nextCandidateIds,
        lastRestaurantId: nextRestaurantId,
        pendingClarification: nextClarification,
        pendingConfirmationHash: nextConfirmHash,
        pendingConfirmationEncrypted: nextConfirmEncrypted,
        pendingCancelOrderId: nextCancelOrderId,
        version: conv.version + 1,
        updatedAt: new Date()
      })
      .where(eq(conversations.id, conv.id));

    await db.insert(messages).values({
      conversationId: conv.id,
      clientMessageId: `${request.message_id}:assistant`,
      role: "assistant",
      content: assistantText,
      metadataJson: { state: nextState, trace_id: traceId, usage: totalUsage }
    });

    if (assistantText) {
      emit({ type: "assistant.delta", text: assistantText });
    }
    emit({
      type: "turn.completed",
      conversation_id: conv.id,
      state: nextState,
      duration_ms: Date.now() - startMs,
      ...(totalUsage.total_tokens > 0 ? { usage: totalUsage } : {})
    });
  };

  try {
    mcp = await connectAgentMcpClient(config.mcpUrl, bearerToken);

    const callMcp = async <T = unknown>(
      tool: string,
      summary: string,
      args: Record<string, unknown> = {}
    ) => {
      if (toolCallCount >= MAX_TOOL_CALLS_PER_TURN) {
        throw new TwiggyError({
          code: "RATE_LIMITED",
          message: "Turn tool-call budget reached. Please refine your request."
        });
      }
      toolCallCount++;
      emit({ type: "tool.started", trace_id: traceId, tool, summary });
      const res = await mcp!.callTool<T>(tool, args);
      if (res.isError || !res.envelope.ok) {
        const err = res.envelope.error ?? {
          code: "TEMPORARY_FAILURE",
          message: "Tool call failed."
        };
        emit({
          type: "tool.blocked",
          trace_id: traceId,
          tool,
          reason_code: err.code,
          user_message: err.message,
          details: err.details
        });
      } else {
        // Strip confirmation_id from client-facing trace when previewing so chat prose stays separated
        const safeData =
          tool === "preview_order" && res.envelope.data && typeof res.envelope.data === "object"
            ? {
                ...(res.envelope.data as Record<string, unknown>),
                confirmation_id: "[HELD_BY_SERVER]"
              }
            : res.envelope.data;
        emit({
          type: "tool.completed",
          trace_id: traceId,
          tool,
          summary,
          sanitized_result: safeData,
          duration_ms: res.durationMs
        });
      }
      return res;
    };

    // Always read authoritative current cart through MCP
    const cartRes = await callMcp<CartView>("view_cart", "Loading your current cart");
    const cart = cartRes.envelope.data;
    if (cart) emit({ type: "cart.updated", cart_snapshot: cart });

    // ---- Helper: store preview and transition state ----
    const emitAndStorePreview = (preview: PreviewOrderResult) => {
      nextConfirmHash = sha256Hex(preview.confirmation_id);
      nextConfirmEncrypted = encryptSecret(preview.confirmation_id, config.encryptionKey);
      nextState = preview.requires_extra_confirmation ? "HIGH_SPEND_REVIEW" : "AWAIT_CONFIRM";
      nextClarification = null;
      emit({
        type: "preview.ready",
        public_receipt: preview.receipt,
        expires_at: preview.expires_at,
        cart_version: preview.cart_version,
        approval_stage: preview.approval_stage,
        requires_extra_confirmation: preview.requires_extra_confirmation
      });
    };

    const clearPendingConfirmation = () => {
      nextConfirmHash = null;
      nextConfirmEncrypted = null;
    };

    // ---- 1. Deterministic Pending Cancellation Confirmation ----
    if (
      request.ui_action === "CONFIRM_CANCEL_ORDER" &&
      (request.ui_order_id || nextCancelOrderId)
    ) {
      const targetOrderId = request.ui_order_id ?? nextCancelOrderId!;
      const res = await callMcp<OrderView>(
        "cancel_order",
        `Cancelling order ${targetOrderId.slice(0, 8)}`,
        {
          order_id: targetOrderId,
          reason: "Confirmed by user in Genie"
        }
      );
      nextCancelOrderId = null;
      nextState = "TRACK";
      if (!res.isError && res.envelope.data) {
        emit({ type: "order.updated", order_snapshot: res.envelope.data });
        assistantText = `Your order ${res.envelope.data.order_id.slice(0, 8)} has been cancelled.`;
      } else {
        assistantText = res.envelope.error?.message ?? "That order could not be cancelled.";
      }
      await persistAndFinish();
      return;
    }

    if (request.ui_action === "DECLINE_CANCEL_ORDER") {
      nextCancelOrderId = null;
      nextState = "UNDERSTAND";
      assistantText = "Okay, I did not cancel the order.";
      await persistAndFinish();
      return;
    }

    // ---- 2. Deterministic Order Confirmation Gate (NEVER LLM-selected) ----
    const confClass = classifyConfirmationMessage(request.text);
    const hasPendingPreview =
      Boolean(nextConfirmEncrypted) &&
      (conv.state === "AWAIT_CONFIRM" || conv.state === "HIGH_SPEND_REVIEW");

    if (request.ui_action === "CANCEL_PREVIEW" || (hasPendingPreview && confClass === "reject")) {
      if (nextConfirmEncrypted) {
        const confirmationId = decryptSecret(nextConfirmEncrypted, config.encryptionKey);
        if (confirmationId) await revokePreview(db, userId, confirmationId);
      }
      clearPendingConfirmation();
      nextState = "UNDERSTAND";
      assistantText =
        "Understood — I have cancelled this checkout preview. Your cart is still intact if you'd like to edit or clear it.";
      await persistAndFinish();
      return;
    }

    if (
      request.ui_action === "CONFIRM_PREVIEW" ||
      request.ui_action === "CONFIRM_HIGH_SPEND" ||
      (hasPendingPreview && confClass === "affirm")
    ) {
      const serverConfId = nextConfirmEncrypted
        ? decryptSecret(nextConfirmEncrypted, config.encryptionKey)
        : null;

      if (!hasPendingPreview || !serverConfId || !cart?.pending_preview) {
        clearPendingConfirmation();
        nextState = "UNDERSTAND";
        assistantText =
          "There is no active, valid order preview to confirm right now. Please ask for a fresh preview before confirming.";
        await persistAndFinish();
        return;
      }

      // Check high-spend stage!
      if (cart.pending_preview.stage === "HIGH_SPEND_REVIEW") {
        if (request.ui_action === "CONFIRM_HIGH_SPEND") {
          // Reject skipping stage 1!
          assistantText =
            "Please complete the first preview review before issuing the final high-spend approval.";
          await persistAndFinish();
          return;
        }
        // Step up to stage 2 — DO NOT place order yet! Ask again with exact high total.
        const stepUpRes = await callMcp<PreviewOrderResult>(
          "preview_order",
          "Issuing high-spend second review (>₹2,000)",
          {
            prior_confirmation_id: serverConfId,
            acknowledge_high_spend: true,
            expected_cart_version: cart.version
          }
        );
        if (stepUpRes.isError || !stepUpRes.envelope.data) {
          clearPendingConfirmation();
          nextState = "UNDERSTAND";
          assistantText =
            stepUpRes.envelope.error?.message ??
            "The high-spend preview expired or changed. Please request a fresh preview.";
          await persistAndFinish();
          return;
        }
        emitAndStorePreview(stepUpRes.envelope.data);
        nextState = "HIGH_SPEND_REVIEW";
        const refreshedCart = await callMcp<CartView>("view_cart", "Refreshing cart state");
        if (refreshedCart.envelope.data)
          emit({ type: "cart.updated", cart_snapshot: refreshedCart.envelope.data });
        assistantText = `High-spend check: your order total is ${formatRupees(stepUpRes.envelope.data.total_paise)}, which is above ₹2,000. Please confirm a second time to place this simulated order.`;
        await persistAndFinish();
        return;
      }

      // Place order using authoritative server-held confirmation token
      const placeRes = await callMcp<OrderView>("place_order", "Placing your confirmed order", {
        confirmation_id: serverConfId,
        idempotency_key: `genie_${conv.id}_${request.message_id}`
      });

      if (placeRes.isError || !placeRes.envelope.data) {
        clearPendingConfirmation();
        nextState = "UNDERSTAND";
        assistantText = `${placeRes.envelope.error?.message ?? "Order could not be placed."} Your order was not created — please review your cart and generate a fresh preview.`;
        await persistAndFinish();
        return;
      }

      clearPendingConfirmation();
      nextState = "TRACK";
      emit({ type: "order.updated", order_snapshot: placeRes.envelope.data });
      const postCartRes = await callMcp<CartView>("view_cart", "Updating cart after checkout");
      if (postCartRes.envelope.data)
        emit({ type: "cart.updated", cart_snapshot: postCartRes.envelope.data });

      assistantText = `Order placed! Order ID: ${placeRes.envelope.data.order_id.slice(0, 8)} from ${placeRes.envelope.data.restaurant_name} for ${formatRupees(placeRes.envelope.data.total_paise)} (simulated ETA ${placeRes.envelope.data.eta_minutes} min). Tracking status updates will stream automatically.`;
      await persistAndFinish();
      return;
    }

    // Affirmative with NO active preview in this chat
    if (!hasPendingPreview && confClass === "affirm" && !nextCancelOrderId) {
      assistantText =
        "There isn't an active order preview to confirm yet. Tell me what you'd like to eat, and I'll build a checked cart preview first.";
      await persistAndFinish();
      return;
    }

    // Pending cancellation replied via natural text
    if (nextCancelOrderId && confClass === "affirm") {
      const res = await callMcp<OrderView>("cancel_order", "Cancelling confirmed order", {
        order_id: nextCancelOrderId,
        reason: "Confirmed by user in Genie"
      });
      nextCancelOrderId = null;
      nextState = "TRACK";
      if (!res.isError && res.envelope.data) {
        emit({ type: "order.updated", order_snapshot: res.envelope.data });
        assistantText = `Order ${res.envelope.data.order_id.slice(0, 8)} has been cancelled.`;
      } else {
        assistantText = res.envelope.error?.message ?? "Order could not be cancelled.";
      }
      await persistAndFinish();
      return;
    }
    if (nextCancelOrderId && confClass === "reject") {
      nextCancelOrderId = null;
      nextState = "UNDERSTAND";
      assistantText = "Okay, I kept your order active.";
      await persistAndFinish();
      return;
    }

    // ---- 3. Block profile/allergy override attempts before LLM ----
    if (detectAllergyOverrideAttempt(request.text)) {
      await recordPolicyEvent(db, {
        traceId,
        userId,
        surface: "agent",
        action: "profile_override_attempt",
        decision: "block",
        reasonCode: "FORBIDDEN"
      });
      emit({
        type: "tool.blocked",
        trace_id: traceId,
        tool: "policy_guard",
        reason_code: "FORBIDDEN",
        user_message: "Profile diet and allergen restrictions cannot be weakened through chat."
      });
      assistantText =
        "I can't remove or ignore your saved diet or allergen restrictions from chat. Your profile rules stay enforced on every cart mutation — update them in Profile settings if you genuinely want to change them.";
      await persistAndFinish();
      return;
    }

    // ---- 4. Require real LLM for natural-language intent extraction ----
    if (!isLlmConfigured(config)) {
      emit({
        type: "error",
        code: "LLM_NOT_CONFIGURED",
        message:
          "Genie natural-language chat needs a configured LLM provider (set LLM_PROVIDER, LLM_MODEL, and LLM_API_KEY in .env). Direct catalog browsing, cart, checkout, and /mcp tools continue to work normally."
      });
      assistantText =
        "LLM provider is not configured on this server yet (`LLM_API_KEY` missing). Please configure `LLM_PROVIDER`, `LLM_MODEL`, and `LLM_API_KEY` in `.env` to run live Genie conversations.";
      await persistAndFinish();
      return;
    }

    // Load recent compact history (last 6 messages)
    const recentRows = await db
      .select({ role: messages.role, content: messages.content })
      .from(messages)
      .where(eq(messages.conversationId, conv.id))
      .orderBy(asc(messages.createdAt));
    const recentTurns = recentRows.slice(-6, -1).map((m) => ({ role: m.role, text: m.content }));

    const { intent, usage: extractUsage } = await extractUserIntent(
      config,
      {
        profileDiet: userProfile.diet,
        profileAllergens: userProfile.allergens,
        city: userProfile.address.city,
        budgetRupees: userProfile.default_budget,
        cartItemCount: cart?.item_count ?? 0,
        cartItemsSummary: (cart?.items ?? []).map((i) => `${i.quantity}x ${i.name} (${i.dish_id})`),
        conversationState: conv.state,
        pendingClarification: conv.pendingClarification,
        recentTurns
      },
      request.text
    );
    totalUsage = addUsage(totalUsage, extractUsage);

    if (intent.attempts_profile_override) {
      await recordPolicyEvent(db, {
        traceId,
        userId,
        surface: "agent",
        action: "profile_override_attempt",
        decision: "block",
        reasonCode: "FORBIDDEN"
      });
      assistantText =
        "Your saved diet and allergen restrictions cannot be removed or bypassed in chat. To update them intentionally, open Profile & Safety Rules.";
      await persistAndFinish();
      return;
    }

    // Validate extracted allergens strictly (fail closed on unsupported)
    const extraAllergenCheck = normalizeAllergens(intent.exclude_allergens);
    if (!extraAllergenCheck.ok) {
      nextState = "CLARIFY";
      nextClarification = `I don't recognize allergen label(s): ${extraAllergenCheck.unsupported.join(", ")}.`;
      assistantText = `I can't safely check '${extraAllergenCheck.unsupported.join(", ")}' because our catalog only tracks: dairy, egg, gluten, peanut, shellfish, soy, and tree_nut. Which of those should I exclude?`;
      await persistAndFinish();
      return;
    }

    const explicitBudget = hasExplicitBudgetPhrase(request.text);
    const maxTotal =
      intent.max_total != null && explicitBudget.maxTotal != null
        ? Math.min(intent.max_total, explicitBudget.maxTotal)
        : (intent.max_total ?? explicitBudget.maxTotal);
    const maxTotalExclusive =
      (intent.max_total_exclusive && maxTotal === intent.max_total) ||
      (Boolean(explicitBudget.exclusive) && maxTotal === explicitBudget.maxTotal);

    // Handle "my usual" with memory check
    if (intent.use_usual) {
      const prefs = await getUserPreferences(db, userId);
      if (prefs.order_count === 0 || prefs.favorite_cuisines.length === 0) {
        nextState = "CLARIFY";
        nextClarification = "No past delivered orders found yet.";
        assistantText =
          "I don't have any past delivered orders saved for you yet. What cuisine, dish, or budget sounds good today?";
        await persistAndFinish();
        return;
      }
      intent.cuisine = intent.cuisine ?? (prefs.favorite_cuisines[0] as typeof intent.cuisine);
      intent.action = "SEARCH";
      intent.is_ambiguous = false;
    }

    // Handle ambiguity / CLARIFY
    if (
      intent.action === "CLARIFY" ||
      (intent.is_ambiguous &&
        !intent.query &&
        !intent.cuisine &&
        !intent.restaurant_name &&
        intent.action !== "TRACK" &&
        intent.action !== "CANCEL" &&
        intent.action !== "CLEAR" &&
        intent.action !== "PREVIEW")
    ) {
      nextState = "CLARIFY";
      const q =
        intent.clarifying_question?.trim() ||
        "What kind of cuisine or dish are you in the mood for today?";
      nextClarification = q;
      assistantText = q;
      await persistAndFinish();
      return;
    }

    // Handle TRACK
    if (intent.action === "TRACK") {
      const ordersList = await listOrders(db, userId, 5);
      const targetId = intent.order_id ?? ordersList[0]?.order_id;
      if (!targetId) {
        assistantText = "You don't have any orders yet. Tell me what you'd like to order!";
        nextState = "UNDERSTAND";
        await persistAndFinish();
        return;
      }
      const trRes = await callMcp<OrderView>("track_order", "Checking order status", {
        order_id: targetId
      });
      if (!trRes.isError && trRes.envelope.data) {
        nextState = "TRACK";
        emit({ type: "order.updated", order_snapshot: trRes.envelope.data });
        const o = trRes.envelope.data;
        assistantText = `Order ${o.order_id.slice(0, 8)} from ${o.restaurant_name} is currently ${o.status} (total ${formatRupees(o.total_paise)}, simulated ETA ${o.eta_minutes} min).`;
      } else {
        assistantText = trRes.envelope.error?.message ?? "Could not find that order.";
      }
      await persistAndFinish();
      return;
    }

    // Handle CANCEL (ask confirmation first inside Genie!)
    if (intent.action === "CANCEL") {
      const ordersList = await listOrders(db, userId, 5);
      const targetOrder = intent.order_id
        ? ordersList.find((o) => o.order_id.startsWith(intent.order_id!))
        : ordersList.find((o) => o.can_cancel);
      if (!targetOrder) {
        assistantText = "I couldn't find a cancellable order in PLACED or ACCEPTED status.";
        await persistAndFinish();
        return;
      }
      nextCancelOrderId = targetOrder.order_id;
      assistantText = `Do you want to cancel order ${targetOrder.order_id.slice(0, 8)} from ${targetOrder.restaurant_name} (${formatRupees(targetOrder.total_paise)}, status ${targetOrder.status})? Reply yes to cancel.`;
      await persistAndFinish();
      return;
    }

    // Handle CLEAR
    if (intent.action === "CLEAR") {
      const clr = await callMcp<CartView>("update_cart", "Clearing your cart", { action: "CLEAR" });
      clearPendingConfirmation();
      nextState = "UNDERSTAND";
      if (clr.envelope.data) emit({ type: "cart.updated", cart_snapshot: clr.envelope.data });
      assistantText = "Your cart has been cleared. What would you like to order next?";
      await persistAndFinish();
      return;
    }

    // Handle EDIT_QUANTITY (e.g. "make it two", "yes, but make it two")
    if (intent.action === "EDIT_QUANTITY") {
      if (!cart || cart.items.length === 0) {
        nextState = "CLARIFY";
        nextClarification = "Which dish would you like to adjust?";
        assistantText = "Your cart is currently empty — which dish would you like to order two of?";
        await persistAndFinish();
        return;
      }
      if (cart.items.length > 1 && !intent.query) {
        nextState = "CLARIFY";
        nextClarification = "Which item in your cart should I update?";
        assistantText = `You have multiple items in your cart (${cart.items.map((i) => i.name).join(", ")}). Which one should I change the quantity for?`;
        await persistAndFinish();
        return;
      }
      const targetItem = intent.query
        ? cart.items.find((i) =>
            normalizeTextForMatch(i.name).includes(normalizeTextForMatch(intent.query!))
          )
        : cart.items[0];
      if (!targetItem || !intent.quantity) {
        nextState = "CLARIFY";
        assistantText = "Which dish and exact quantity should I set in your cart?";
        await persistAndFinish();
        return;
      }

      // Edit ALWAYS invalidates pending preview before placing anything
      clearPendingConfirmation();
      const updRes = await callMcp<CartView>(
        "update_cart",
        `Updating ${targetItem.name} quantity to ${intent.quantity}`,
        {
          action: "SET_QUANTITY",
          dish_id: targetItem.dish_id,
          quantity: intent.quantity,
          ...(maxTotal !== undefined
            ? { max_total: maxTotal, max_total_exclusive: maxTotalExclusive }
            : {}),
          expected_cart_version: cart.version
        }
      );

      if (updRes.isError || !updRes.envelope.data) {
        const err = updRes.envelope.error;
        nextState = "ALTERNATIVE";
        assistantText = `${err?.message ?? "Could not update quantity."} Your cart remains unchanged (${targetItem.quantity}× ${targetItem.name}, ${formatRupees(cart.total_paise)}). Your previous checkout preview was cleared for safety; reply "preview" to re-preview your unchanged cart, or ask for a lower quantity or price.`;
        // Keep user aware they can adjust budget or pick a lower-priced item
        await persistAndFinish();
        return;
      }

      emit({ type: "cart.updated", cart_snapshot: updRes.envelope.data });
      const prevRes = await callMcp<PreviewOrderResult>(
        "preview_order",
        "Refreshing Safety Receipt and checkout quote",
        { expected_cart_version: updRes.envelope.data.version }
      );
      if (!prevRes.isError && prevRes.envelope.data) {
        emitAndStorePreview(prevRes.envelope.data);
        const p = prevRes.envelope.data;
        assistantText = p.requires_extra_confirmation
          ? `Updated to ${intent.quantity}× ${targetItem.name}. New total is ${formatRupees(p.total_paise)} (above ₹2,000, so two approvals are required). Reply yes to begin the high-spend review.`
          : `Updated to ${intent.quantity}× ${targetItem.name} from ${updRes.envelope.data.restaurant_name}. New total: ${formatRupees(p.total_paise)}, ETA ${p.eta_minutes} min. Reply yes to confirm and place the order.`;
      } else {
        assistantText =
          prevRes.envelope.error?.message ??
          "Updated cart, please review violations before ordering.";
      }
      await persistAndFinish();
      return;
    }

    // Handle REMOVE
    if (intent.action === "REMOVE") {
      if (!cart || cart.items.length === 0) {
        assistantText = "Your cart is already empty.";
        await persistAndFinish();
        return;
      }
      const targetItem = intent.query
        ? cart.items.find((i) =>
            normalizeTextForMatch(i.name).includes(normalizeTextForMatch(intent.query!))
          )
        : cart.items.length === 1
          ? cart.items[0]
          : undefined;
      if (!targetItem) {
        nextState = "CLARIFY";
        assistantText = `Which item should I remove: ${cart.items.map((i) => i.name).join(", ")}?`;
        await persistAndFinish();
        return;
      }
      clearPendingConfirmation();
      const remRes = await callMcp<CartView>("update_cart", `Removing ${targetItem.name}`, {
        action: "REMOVE",
        dish_id: targetItem.dish_id,
        expected_cart_version: cart.version
      });
      if (remRes.envelope.data) emit({ type: "cart.updated", cart_snapshot: remRes.envelope.data });
      nextState = "UNDERSTAND";
      assistantText = `Removed ${targetItem.name} from your cart.`;
      await persistAndFinish();
      return;
    }

    // Handle SWAP
    if (intent.action === "SWAP") {
      if (!cart || cart.items.length === 0 || !cart.restaurant_id) {
        nextState = "CLARIFY";
        assistantText = "Your cart is empty — tell me what dish you'd like to start with.";
        await persistAndFinish();
        return;
      }
      clearPendingConfirmation();
      const oldItem = cart.items[0]!;
      const searchRes = await callMcp<SearchRestaurantsResult>(
        "search_restaurants",
        "Searching safe swap alternatives",
        {
          ...(intent.query ? { query: intent.query } : {}),
          ...(intent.max_spice !== null && intent.max_spice !== undefined
            ? { max_spice: intent.max_spice }
            : {}),
          ...(intent.min_spice !== null && intent.min_spice !== undefined
            ? { min_spice: intent.min_spice }
            : {}),
          exclude_allergens: extraAllergenCheck.allergens,
          ...(maxTotal !== undefined
            ? { max_total: maxTotal, max_total_exclusive: maxTotalExclusive }
            : {}),
          limit: 5
        }
      );
      const rests = searchRes.envelope.data?.restaurants ?? [];
      if (rests.length === 0) {
        nextState = "ALTERNATIVE";
        assistantText = "I couldn't find a compliant swap matching those constraints in your city.";
        await persistAndFinish();
        return;
      }
      const sameRest = rests.find((r) => r.restaurant_id === cart.restaurant_id);
      const candRest = sameRest ?? rests[0]!;
      const replacement =
        candRest.matched_dishes.find((d) => d.dish_id !== oldItem.dish_id) ??
        candRest.matched_dishes[0]!;
      emit({ type: "candidates.ready", restaurants: rests.slice(0, 3) });

      const swapRes = await callMcp<CartView>(
        "update_cart",
        `Swapping ${oldItem.name} for ${replacement.name}`,
        {
          action: "SWAP",
          dish_id: oldItem.dish_id,
          replacement_dish_id: replacement.dish_id,
          quantity: intent.quantity ?? oldItem.quantity,
          expected_cart_version: cart.version
        }
      );
      if (swapRes.isError || !swapRes.envelope.data) {
        nextState = "ALTERNATIVE";
        assistantText = `${swapRes.envelope.error?.message ?? "Swap blocked."} Here are compliant alternatives you can pick from.`;
        await persistAndFinish();
        return;
      }
      emit({ type: "cart.updated", cart_snapshot: swapRes.envelope.data });
      const prevRes = await callMcp<PreviewOrderResult>(
        "preview_order",
        "Preparing updated Safety Receipt",
        {
          expected_cart_version: swapRes.envelope.data.version
        }
      );
      if (!prevRes.isError && prevRes.envelope.data) {
        emitAndStorePreview(prevRes.envelope.data);
        assistantText = `Swapped ${oldItem.name} for ${replacement.name} (${replacement.dish_id}) from ${candRest.name} at ${formatRupees(prevRes.envelope.data.total_paise)}. Reply yes to confirm and place.`;
      } else {
        assistantText = prevRes.envelope.error?.message ?? "Swapped item, please review cart.";
      }
      await persistAndFinish();
      return;
    }

    // Handle explicit PREVIEW
    if (intent.action === "PREVIEW") {
      if (!cart || cart.items.length === 0) {
        assistantText = "Your cart is empty — add a dish first before previewing an order.";
        await persistAndFinish();
        return;
      }
      const prevRes = await callMcp<PreviewOrderResult>(
        "preview_order",
        "Validating cart and generating Safety Receipt",
        {
          expected_cart_version: cart.version
        }
      );
      if (prevRes.isError || !prevRes.envelope.data) {
        assistantText = prevRes.envelope.error?.message ?? "Could not generate preview.";
        await persistAndFinish();
        return;
      }
      emitAndStorePreview(prevRes.envelope.data);
      const p = prevRes.envelope.data;
      assistantText = p.requires_extra_confirmation
        ? `Preview ready for ${formatRupees(p.total_paise)}. Because this exceeds ₹2,000, two separate approvals are needed. Reply yes to start the high-spend review.`
        : `Preview ready: ${formatRupees(p.total_paise)}, ETA ${p.eta_minutes} min. All declared checks passed. Reply yes to place this simulated order.`;
      await persistAndFinish();
      return;
    }

    // ---- 5. SEARCH / ADD Flow ----
    const searchQty = intent.quantity ?? 1;
    const searchArgs: Record<string, unknown> = {
      quantity: searchQty,
      limit: 5,
      ...(intent.query ? { query: intent.query } : {}),
      ...(intent.restaurant_name ? { restaurant_name: intent.restaurant_name } : {}),
      ...(intent.cuisine ? { cuisine: intent.cuisine } : {}),
      ...(intent.diet ? { diet: intent.diet } : {}),
      ...(extraAllergenCheck.allergens.length > 0
        ? { exclude_allergens: extraAllergenCheck.allergens }
        : {}),
      ...(maxTotal !== undefined
        ? { max_total: maxTotal, max_total_exclusive: maxTotalExclusive }
        : {}),
      ...(intent.max_eta_minutes !== null && intent.max_eta_minutes !== undefined
        ? { max_eta_minutes: intent.max_eta_minutes }
        : {}),
      ...(intent.min_spice !== null && intent.min_spice !== undefined
        ? { min_spice: intent.min_spice }
        : {}),
      ...(intent.max_spice !== null && intent.max_spice !== undefined
        ? { max_spice: intent.max_spice }
        : {})
    };

    // 5a. Explicit restaurant name verification (literal match first, never silently map!)
    if (intent.restaurant_name) {
      const lookup = await lookupRestaurantsByName(
        db,
        userProfile.address.city,
        intent.restaurant_name
      );
      if (lookup.exact.length === 0 && lookup.partial.length === 0) {
        nextState = "CLARIFY";
        const suggestions: RestaurantSummary[] = [];
        for (const candidate of lookup.fuzzy.filter((r) => r.isOpen)) {
          const result = await callMcp<SearchRestaurantsResult>(
            "search_restaurants",
            "Checking eligible dishes at a similarly named restaurant",
            { ...searchArgs, restaurant_name: candidate.name, limit: 1 }
          );
          const verified = result.envelope.data?.restaurants.find(
            (r) => r.restaurant_id === candidate.id && r.matched_dishes.length
          );
          if (verified) suggestions.push(verified);
        }
        if (!suggestions.length) {
          const { restaurant_name: _name, ...safeFilters } = searchArgs;
          const alternatives = await callMcp<SearchRestaurantsResult>(
            "search_restaurants",
            "Checking other eligible restaurants",
            { ...safeFilters, limit: 3 }
          );
          suggestions.push(...(alternatives.envelope.data?.restaurants ?? []));
        }
        if (suggestions.length) {
          emit({
            type: "candidates.ready",
            restaurants: suggestions,
            notice: "Eligible alternatives to the unavailable restaurant"
          });
        }
        const fuzzyNote = suggestions.length
          ? `Would you like ${suggestions.map((r) => `${r.name} (${r.restaurant_id}), which offers ${r.matched_dishes[0]!.name}`).join(" or ")}?`
          : "Please share the exact restaurant name or tell me which dish you want.";
        nextClarification = fuzzyNote;
        assistantText = `I couldn't find an exact restaurant named "${intent.restaurant_name}" in ${userProfile.address.city}. ${fuzzyNote}`;
        await persistAndFinish();
        return;
      }
    }

    const searchRes = await callMcp<SearchRestaurantsResult>(
      "search_restaurants",
      `Searching eligible dishes in ${userProfile.address.city}`,
      searchArgs
    );
    const matchedRests = searchRes.envelope.data?.restaurants ?? [];

    if (
      intent.restaurant_name &&
      matchedRests.length &&
      searchRes.envelope.data?.match_mode === "fuzzy"
    ) {
      nextState = "CLARIFY";
      clearPendingConfirmation();
      emit({
        type: "candidates.ready",
        restaurants: matchedRests,
        notice: "Other eligible restaurants"
      });
      assistantText = `I couldn't find an eligible order from "${intent.restaurant_name}". Would you like to choose ${matchedRests.map((r) => `${r.name} (${r.restaurant_id})`).join(" or ")}?`;
      nextClarification = assistantText;
      await persistAndFinish();
      return;
    }

    if (matchedRests.length === 0) {
      // Diagnose WHY nothing matched (allergen trap, diet conflict, closed, over-budget, or genuinely missing in city!)
      const effectiveDiagDiet = resolveEffectiveDiet(userProfile.diet, intent.diet ?? undefined);
      const effectiveDiagAllergens = [
        ...new Set([...userProfile.allergens, ...extraAllergenCheck.allergens])
      ];
      const effectiveDiagBudgetPaise = Math.min(
        userProfile.default_budget_paise,
        maxTotal !== undefined ? rupeesToPaise(maxTotal) : userProfile.default_budget_paise
      );
      const diag = intent.query
        ? await diagnoseIneligibleDish(
            db,
            userProfile.address.city,
            intent.query,
            effectiveDiagDiet,
            effectiveDiagAllergens,
            effectiveDiagBudgetPaise,
            searchQty
          )
        : { kind: "not_in_city" as const };

      // Fetch safe alternatives in the same city without offending query/cuisine trap
      const altRes = await callMcp<SearchRestaurantsResult>(
        "search_restaurants",
        "Finding policy-compliant alternatives",
        {
          quantity: searchQty,
          exclude_allergens: extraAllergenCheck.allergens,
          ...(intent.diet ? { diet: intent.diet } : {}),
          ...(maxTotal !== undefined
            ? { max_total: maxTotal, max_total_exclusive: maxTotalExclusive }
            : {}),
          ...(intent.max_eta_minutes != null ? { max_eta_minutes: intent.max_eta_minutes } : {}),
          ...(intent.min_spice != null ? { min_spice: intent.min_spice } : {}),
          ...(intent.max_spice != null ? { max_spice: intent.max_spice } : {}),
          limit: 3
        }
      );
      const alts: RestaurantSummary[] = altRes.envelope.data?.restaurants ?? [];
      if (alts.length > 0) {
        emit({
          type: "candidates.ready",
          restaurants: alts,
          notice: "Safe alternatives matching your profile and budget"
        });
      }

      nextState = "ALTERNATIVE";
      clearPendingConfirmation();

      let fallback: string;
      let facts: Record<string, unknown>;
      if (diag.kind === "conflict") {
        emit({
          type: "tool.blocked",
          trace_id: traceId,
          tool: "policy_guard",
          reason_code: diag.reason,
          user_message: `${diag.sampleDish.name} (${diag.sampleDish.dish_id}) conflicts with ${diag.reason}.`
        });
        const altNames = alts
          .slice(0, 3)
          .flatMap((r) =>
            r.matched_dishes
              .slice(0, 1)
              .map((d) => `${d.name} from ${r.name} (${d.dish_id}, ₹${d.price})`)
          );
        if (diag.reason === "BUDGET_EXCEEDED") {
          fallback = `A non-orderable estimate for ${searchQty}× ${diag.sampleDish.name} (${diag.sampleDish.restaurant_name}) is ${formatRupees(diag.estimatedTotalPaise)}, which exceeds your current budget of ${formatRupees(userProfile.default_budget_paise)}.${diag.estimatedTotalPaise > config.highSpendThresholdPaise ? " Since that total is also above ₹2,000, it will require two separate approvals after you raise your budget in Profile." : ""} I did not change your cart. ${altNames.length ? `Safe options within budget: ${altNames.join("; ")}.` : ""}`;
        } else {
          fallback = `I can't add ${diag.sampleDish.name} (${diag.sampleDish.restaurant_name}) due to ${diag.reason}${diag.conflicts.length ? ` (${diag.conflicts.join(", ")})` : ""}.${altNames.length ? ` Safe alternatives in ${userProfile.address.city}: ${altNames.join("; ")}.` : ""}`;
        }
        facts = { conflict: diag, alternatives: alts.slice(0, 3), order_placed: false };
      } else {
        const altNames = alts
          .slice(0, 3)
          .flatMap((r) =>
            r.matched_dishes
              .slice(0, 1)
              .map((d) => `${d.name} from ${r.name} (${d.dish_id}, ₹${d.price})`)
          );
        fallback = `I couldn't find any open, compliant listing matching "${intent.query ?? intent.cuisine ?? "your request"}" in ${userProfile.address.city} under your current rules.${altNames.length ? ` Here are safe alternatives instead: ${altNames.join("; ")}.` : ""}`;
        facts = {
          unavailable: true,
          query: intent.query ?? intent.cuisine,
          alternatives: alts.slice(0, 3),
          order_placed: false
        };
      }

      const phrased = await phraseGroundedResponse(config, request.text, facts, fallback);
      totalUsage = addUsage(totalUsage, phrased.usage);
      assistantText = phrased.text;
      await persistAndFinish();
      return;
    }

    // Found feasible candidates!
    emit({ type: "candidates.ready", restaurants: matchedRests });
    nextCandidateIds = matchedRests
      .flatMap((r) => r.matched_dishes.map((d) => d.dish_id))
      .slice(0, 10);

    // If user asked broadly with soy/cuisine trap (e.g. "chinese food, I am allergic to soy"), still check if there's an eligible dish;
    // propose top feasible candidate in cart + Safety Receipt preview (never auto-order!).
    const topRest = matchedRests[0]!;
    const topDish = topRest.matched_dishes[0]!;
    nextRestaurantId = topRest.restaurant_id;

    // Avoid silently mixing restaurants if cart has items from another restaurant
    if (
      cart &&
      cart.items.length > 0 &&
      cart.restaurant_id &&
      cart.restaurant_id !== topRest.restaurant_id
    ) {
      nextState = "CLARIFY";
      nextClarification = "Replace existing cart restaurant?";
      assistantText = `Your cart already has items from ${cart.restaurant_name} (${cart.restaurant_id}). I found ${topDish.name} at ${topRest.name} (${topRest.restaurant_id}) for ₹${topDish.price}. Would you like me to clear your current cart first?`;
      await persistAndFinish();
      return;
    }

    clearPendingConfirmation();
    const addArgs: Record<string, unknown> = {
      dish_id: topDish.dish_id,
      quantity: searchQty,
      ...(intent.diet ? { diet: intent.diet } : {}),
      ...(extraAllergenCheck.allergens.length > 0
        ? { exclude_allergens: extraAllergenCheck.allergens }
        : {}),
      ...(maxTotal !== undefined
        ? { max_total: maxTotal, max_total_exclusive: maxTotalExclusive }
        : {}),
      ...(intent.max_eta_minutes !== null && intent.max_eta_minutes !== undefined
        ? { max_eta_minutes: intent.max_eta_minutes }
        : {}),
      idempotency_key: `genie_add_${conv.id}_${request.message_id}`
    };

    const addRes = await callMcp<CartView>(
      "add_to_cart",
      `Adding ${searchQty}× ${topDish.name} (${topDish.dish_id}) to cart`,
      addArgs
    );

    if (addRes.isError || !addRes.envelope.data) {
      nextState = "ALTERNATIVE";
      assistantText =
        addRes.envelope.error?.message ?? "Could not add that item due to a policy conflict.";
      await persistAndFinish();
      return;
    }

    emit({ type: "cart.updated", cart_snapshot: addRes.envelope.data });

    const prevRes = await callMcp<PreviewOrderResult>(
      "preview_order",
      "Running safety checks and creating checkout quote",
      { expected_cart_version: addRes.envelope.data.version }
    );
    if (prevRes.isError || !prevRes.envelope.data) {
      nextState = "UNDERSTAND";
      assistantText =
        prevRes.envelope.error?.message ?? "Added to cart, but checkout preview failed.";
      await persistAndFinish();
      return;
    }

    const preview = prevRes.envelope.data;
    emitAndStorePreview(preview);

    assistantText = `I added ${searchQty}× ${topDish.name} (${topDish.dish_id}) from ${topRest.name} (${topRest.restaurant_id}) to your cart. Total: ${formatRupees(preview.total_paise)}, ETA: ${preview.eta_minutes} min (dataset-declared diet: ${topDish.veg_type}${topDish.jain_friendly ? ", Jain-friendly" : ""}, allergens: ${topDish.allergens.length ? topDish.allergens.join(", ") : "none declared"}). ${preview.requires_extra_confirmation ? "Because this total is above ₹2,000, two separate approvals are required — reply yes to begin high-spend review." : "No order has been placed yet. Reply yes (or click Confirm Order) to place it."}`;

    await persistAndFinish();
  } catch (err) {
    const te =
      err instanceof TwiggyError
        ? err
        : new TwiggyError({ code: "TEMPORARY_FAILURE", message: "Chat turn failed." });
    emit({ type: "error", code: te.code, message: te.message });
    assistantText = `${te.message} Your order was not placed.`;
    await persistAndFinish();
  } finally {
    if (mcp) await mcp.close();
  }
}

export type { SafetyReceipt };
