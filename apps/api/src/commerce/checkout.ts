import { and, asc, eq, inArray, isNull, ne } from "drizzle-orm";
import type {
  Allergen,
  ApprovalStage,
  City,
  Cuisine,
  Diet,
  OrderView,
  RequestConstraints,
  SafetyReceipt,
  VegType
} from "@twiggy/contracts";
import {
  addresses,
  cartItems,
  carts,
  checkoutPreviews,
  dishes,
  idempotencyKeys,
  orderEvents,
  orderItems,
  orders,
  profiles,
  restaurants,
  type TwiggyDb
} from "@twiggy/db";
import {
  calculateCartTotals,
  createSafetyReceipt,
  estimateCartETA,
  isHighSpendPaise,
  mergeTighterConstraints,
  paiseToRupees,
  positiveRupeesToPaise,
  validateCart
} from "@twiggy/domain";
import type { AppConfig } from "../config.js";
import { canonicalJsonHash, generateConfirmationId, sha256Hex } from "../safety/crypto.js";
import { TwiggyError } from "../safety/errors.js";
import { ensureActiveCart } from "./carts.js";
import { formatOrderView } from "./orders.js";

const FIRST_TRANSITION_MS = 10_000;

/** Revoke an owned, unused quote without mutating the basket. */
export async function revokePreview(db: TwiggyDb, userId: string, confirmationId: string) {
  await db
    .update(checkoutPreviews)
    .set({ invalidatedAt: new Date() })
    .where(
      and(
        eq(checkoutPreviews.userId, userId),
        eq(checkoutPreviews.confirmationHash, sha256Hex(confirmationId)),
        isNull(checkoutPreviews.usedAt),
        isNull(checkoutPreviews.invalidatedAt)
      )
    );
}

interface CanonicalSnapshot {
  user_id: string;
  cart_id: string;
  cart_version: number;
  profile_version: number;
  profile_diet: Diet;
  profile_allergens: string[];
  profile_budget_paise: number;
  address_id: string;
  address_version: number;
  address_city: City;
  address_lat: number;
  address_lng: number;
  restaurant_id: string;
  restaurant_city: City;
  restaurant_is_open: boolean;
  catalog_version: string;
  items: Array<{
    dish_id: string;
    name: string;
    veg_type: VegType;
    jain_friendly: boolean;
    allergens: string[];
    quantity: number;
    unit_price_paise: number;
    prep_minutes: number;
  }>;
  subtotal_paise: number;
  delivery_fee_paise: number;
  taxes_paise: number;
  total_paise: number;
  eta_minutes: number;
  distance_km: number;
  effective_budget_paise: number;
  effective_budget_exclusive: boolean;
  effective_max_eta_minutes: number | null;
}

function normalizeConstraints(raw: unknown): RequestConstraints {
  const obj = (raw ?? {}) as Partial<RequestConstraints>;
  return {
    diet: obj.diet,
    exclude_allergens: Array.isArray(obj.exclude_allergens) ? obj.exclude_allergens : [],
    max_total_paise: typeof obj.max_total_paise === "number" ? obj.max_total_paise : undefined,
    max_total_exclusive: Boolean(obj.max_total_exclusive),
    max_eta_minutes: typeof obj.max_eta_minutes === "number" ? obj.max_eta_minutes : undefined,
    min_spice: typeof obj.min_spice === "number" ? obj.min_spice : undefined,
    max_spice: typeof obj.max_spice === "number" ? obj.max_spice : undefined,
    cuisine: obj.cuisine,
    sources: obj.sources && typeof obj.sources === "object" ? obj.sources : {}
  };
}

export interface PreviewOrderParams {
  max_total?: number;
  max_total_exclusive?: boolean;
  max_eta_minutes?: number;
  prior_confirmation_id?: string;
  acknowledge_high_spend?: boolean;
  expected_cart_version?: number;
}

export interface PreviewOrderResult {
  confirmation_id: string;
  expires_at: string;
  cart_id: string;
  cart_version: number;
  items: Array<{
    dish_id: string;
    name: string;
    quantity: number;
    unit_price_paise: number;
    unit_price: number;
    line_total_paise: number;
    line_total: number;
    veg_type: VegType;
    jain_friendly: boolean;
    allergens: Allergen[];
  }>;
  total_paise: number;
  total: number;
  eta_minutes: number;
  approval_stage: ApprovalStage;
  requires_extra_confirmation: boolean;
  receipt: SafetyReceipt;
}

export async function previewOrder(
  db: TwiggyDb,
  userId: string,
  params: PreviewOrderParams,
  config: AppConfig,
  clockNow: () => Date = () => new Date()
): Promise<PreviewOrderResult> {
  const now = clockNow();

  return db.transaction(async (tx) => {
    // Consistent lock order: profiles -> addresses -> carts -> restaurants -> dishes
    const [profile] = await tx
      .select()
      .from(profiles)
      .where(eq(profiles.userId, userId))
      .for("update");
    if (!profile) throw new TwiggyError({ code: "NOT_FOUND", message: "Profile not found." });

    const [addr] = await tx
      .select()
      .from(addresses)
      .where(and(eq(addresses.userId, userId), eq(addresses.isDefault, true)))
      .for("update");
    if (!addr) throw new TwiggyError({ code: "NOT_FOUND", message: "Address not found." });

    const cartInit = await ensureActiveCart(tx, userId);
    const [cart] = await tx.select().from(carts).where(eq(carts.id, cartInit.id)).for("update");
    if (!cart) throw new TwiggyError({ code: "NOT_FOUND", message: "Active cart not found." });

    if (
      params.expected_cart_version !== undefined &&
      cart.version !== params.expected_cart_version
    ) {
      throw new TwiggyError({
        code: "STALE_CART",
        message: `Cart version mismatch: expected ${params.expected_cart_version}, current ${cart.version}.`
      });
    }

    const lineRows = await tx
      .select({
        dishId: cartItems.dishId,
        quantity: cartItems.quantity
      })
      .from(cartItems)
      .where(eq(cartItems.cartId, cart.id))
      .orderBy(asc(cartItems.dishId));

    if (lineRows.length === 0 || !cart.restaurantId) {
      throw new TwiggyError({
        code: "CART_EMPTY",
        message: "Cannot preview an empty cart.",
        suggestedAction: "Search and add at least one eligible dish first."
      });
    }

    const [rest] = await tx
      .select({
        id: restaurants.id,
        name: restaurants.name,
        city: restaurants.city,
        cuisine: restaurants.cuisine,
        lat: restaurants.lat,
        lng: restaurants.lng,
        openHours: restaurants.openHours,
        isOpen: restaurants.isOpen,
        catalogVersion: restaurants.catalogVersion
      })
      .from(restaurants)
      .where(eq(restaurants.id, cart.restaurantId))
      .for("update");
    if (!rest) throw new TwiggyError({ code: "NOT_FOUND", message: "Restaurant not found." });

    const dishIds = lineRows.map((l) => l.dishId).sort();
    const dishRows = await tx
      .select()
      .from(dishes)
      .where(inArray(dishes.id, dishIds))
      .orderBy(asc(dishes.id))
      .for("update");

    const dishMap = new Map(dishRows.map((d) => [d.id, d]));
    const policyLines = lineRows.map((l) => {
      const d = dishMap.get(l.dishId);
      if (!d) throw new TwiggyError({ code: "NOT_FOUND", message: `Dish '${l.dishId}' missing.` });
      return {
        quantity: l.quantity,
        dish: {
          id: d.id,
          restaurantId: d.restaurantId,
          name: d.name,
          vegType: d.vegType as VegType,
          jainFriendly: d.jainFriendly,
          spiceLevel: d.spiceLevel,
          allergens: d.allergens,
          pricePaise: d.pricePaise,
          prepMinutes: d.prepMinutes,
          rating: d.rating
        }
      };
    });

    const incoming: Partial<RequestConstraints> = {};
    if (params.max_total !== undefined) {
      incoming.max_total_paise = positiveRupeesToPaise(params.max_total);
      incoming.max_total_exclusive = Boolean(params.max_total_exclusive);
    }
    if (params.max_eta_minutes !== undefined) {
      incoming.max_eta_minutes = params.max_eta_minutes;
    }
    const effectiveRequest = mergeTighterConstraints(
      normalizeConstraints(cart.constraintSnapshot),
      incoming,
      "user_request"
    );

    const decision = validateCart(
      policyLines,
      {
        id: rest.id,
        name: rest.name,
        city: rest.city as City,
        cuisine: rest.cuisine as Cuisine,
        lat: rest.lat,
        lng: rest.lng,
        openHours: rest.openHours,
        isOpen: rest.isOpen
      },
      {
        diet: profile.diet as Diet,
        allergens: profile.allergens,
        defaultBudgetPaise: profile.defaultBudgetPaise,
        city: addr.city as City,
        version: profile.version
      },
      { city: addr.city as City, lat: addr.lat, lng: addr.lng, version: addr.version },
      effectiveRequest,
      config.simulatorSpeedKph,
      now.toISOString()
    );

    if (!decision.allowed) {
      const primary = decision.violations[0]!;
      throw new TwiggyError({
        code: primary.code,
        message: primary.message,
        details: { violations: decision.violations, actual: primary.actual, limit: primary.limit },
        suggestedAction: primary.suggested_action
      });
    }

    const totals = calculateCartTotals(
      policyLines.map((l) => ({ unitPricePaise: l.dish.pricePaise, quantity: l.quantity }))
    );
    const eta = estimateCartETA(
      policyLines.map((l) => l.dish.prepMinutes),
      rest,
      addr,
      config.simulatorSpeedKph
    );

    const snapshot: CanonicalSnapshot = {
      user_id: userId,
      cart_id: cart.id,
      cart_version: cart.version,
      profile_version: profile.version,
      profile_diet: profile.diet as Diet,
      profile_allergens: [...profile.allergens].sort(),
      profile_budget_paise: profile.defaultBudgetPaise,
      address_id: addr.id,
      address_version: addr.version,
      address_city: addr.city as City,
      address_lat: addr.lat,
      address_lng: addr.lng,
      restaurant_id: rest.id,
      restaurant_city: rest.city as City,
      restaurant_is_open: rest.isOpen,
      catalog_version: rest.catalogVersion,
      items: policyLines.map((l) => ({
        dish_id: l.dish.id,
        name: l.dish.name,
        veg_type: l.dish.vegType,
        jain_friendly: l.dish.jainFriendly,
        allergens: [...l.dish.allergens].sort(),
        quantity: l.quantity,
        unit_price_paise: l.dish.pricePaise,
        prep_minutes: l.dish.prepMinutes
      })),
      subtotal_paise: totals.subtotalPaise,
      delivery_fee_paise: totals.deliveryFeePaise,
      taxes_paise: totals.taxesPaise,
      total_paise: totals.totalPaise,
      eta_minutes: eta.etaMinutes,
      distance_km: eta.distanceKm,
      effective_budget_paise: decision.effectiveBudgetPaise,
      effective_budget_exclusive: decision.effectiveBudgetExclusive,
      effective_max_eta_minutes: decision.effectiveMaxEtaMinutes
    };
    const snapshotHash = canonicalJsonHash(snapshot);

    // High-spend (>₹2,000 strictly) two-stage step-up
    const highSpend = isHighSpendPaise(totals.totalPaise, config.highSpendThresholdPaise);
    let stage: ApprovalStage = "NORMAL";
    let priorHash: string | null = null;

    if (highSpend) {
      if (params.prior_confirmation_id && params.acknowledge_high_spend === true) {
        priorHash = sha256Hex(params.prior_confirmation_id);
        const [prior] = await tx
          .select()
          .from(checkoutPreviews)
          .where(
            and(
              eq(checkoutPreviews.confirmationHash, priorHash),
              eq(checkoutPreviews.userId, userId)
            )
          )
          .for("update");
        if (!prior) {
          throw new TwiggyError({
            code: "CONFIRMATION_REQUIRED",
            message: "Prior stage-1 high-spend confirmation was not found for this user."
          });
        }
        if (prior.usedAt) {
          throw new TwiggyError({
            code: "CONFIRMATION_USED",
            message: "Prior stage-1 confirmation has already been used."
          });
        }
        if (prior.invalidatedAt || prior.stage !== "HIGH_SPEND_REVIEW") {
          throw new TwiggyError({
            code: "STALE_QUOTE",
            message: "Prior confirmation is invalid for high-spend step-up."
          });
        }
        if (prior.expiresAt.getTime() <= now.getTime()) {
          throw new TwiggyError({
            code: "CONFIRMATION_EXPIRED",
            message: "Stage-1 high-spend confirmation expired. Start a new preview."
          });
        }
        if (prior.snapshotHash !== snapshotHash) {
          throw new TwiggyError({
            code: "STALE_QUOTE",
            message:
              "Cart, price, profile, or restaurant changed since stage-1 preview. Preview again."
          });
        }
        // Consume stage-1 quote atomically
        await tx
          .update(checkoutPreviews)
          .set({ usedAt: now })
          .where(eq(checkoutPreviews.confirmationHash, priorHash));
        stage = "HIGH_SPEND_APPROVED";
      } else {
        stage = "HIGH_SPEND_REVIEW";
      }
    }

    // Persist tightened request constraints on cart if provided at preview time
    if (params.max_total !== undefined || params.max_eta_minutes !== undefined) {
      await tx
        .update(carts)
        .set({ constraintSnapshot: effectiveRequest, updatedAt: now })
        .where(eq(carts.id, cart.id));
    }

    // Invalidate older unused previews on same cart
    await tx
      .update(checkoutPreviews)
      .set({ invalidatedAt: now })
      .where(
        and(
          eq(checkoutPreviews.cartId, cart.id),
          isNull(checkoutPreviews.usedAt),
          isNull(checkoutPreviews.invalidatedAt)
        )
      );

    const confirmationId = generateConfirmationId();
    const confirmationHash = sha256Hex(confirmationId);
    const expiresAt = new Date(now.getTime() + config.confirmationTtlSeconds * 1000);
    const requiresExtra = stage === "HIGH_SPEND_REVIEW";

    const receipt = createSafetyReceipt({
      catalogVersion: rest.catalogVersion,
      profileVersion: profile.version,
      addressVersion: addr.version,
      cartId: cart.id,
      cartVersion: cart.version,
      restaurantId: rest.id,
      restaurantName: rest.name,
      restaurantCity: rest.city as City,
      restaurantOpen: rest.isOpen,
      restaurantOpenHours: rest.openHours,
      deliveryCity: addr.city as City,
      totals,
      eta,
      approvalStage: stage,
      requiresExtraConfirmation: requiresExtra,
      expiresAt: expiresAt.toISOString(),
      decision,
      checkedAt: now.toISOString()
    });

    await tx.insert(checkoutPreviews).values({
      confirmationHash,
      userId,
      cartId: cart.id,
      cartVersion: cart.version,
      profileVersion: profile.version,
      addressVersion: addr.version,
      catalogVersion: rest.catalogVersion,
      snapshotHash,
      snapshotJson: snapshot as unknown as Record<string, unknown>,
      receiptJson: receipt as unknown as Record<string, unknown>,
      stage,
      priorConfirmationHash: priorHash,
      expiresAt
    });

    return {
      confirmation_id: confirmationId,
      expires_at: expiresAt.toISOString(),
      cart_id: cart.id,
      cart_version: cart.version,
      items: policyLines.map((l) => ({
        dish_id: l.dish.id,
        name: l.dish.name,
        quantity: l.quantity,
        unit_price_paise: l.dish.pricePaise,
        unit_price: paiseToRupees(l.dish.pricePaise),
        line_total_paise: l.dish.pricePaise * l.quantity,
        line_total: paiseToRupees(l.dish.pricePaise * l.quantity),
        veg_type: l.dish.vegType,
        jain_friendly: l.dish.jainFriendly,
        allergens: l.dish.allergens as Allergen[]
      })),
      total_paise: totals.totalPaise,
      total: paiseToRupees(totals.totalPaise),
      eta_minutes: eta.etaMinutes,
      approval_stage: stage,
      requires_extra_confirmation: requiresExtra,
      receipt
    };
  });
}

export async function placeOrder(
  db: TwiggyDb,
  userId: string,
  params: { confirmation_id: string; idempotency_key?: string },
  config: AppConfig,
  clockNow: () => Date = () => new Date()
): Promise<OrderView> {
  const now = clockNow();
  const confirmationHash = sha256Hex(params.confirmation_id);
  const requestHash = canonicalJsonHash({ op: "place_order", confirmationHash });

  return db.transaction(async (tx) => {
    if (params.idempotency_key) {
      const [existingKey] = await tx
        .select()
        .from(idempotencyKeys)
        .where(
          and(
            eq(idempotencyKeys.userId, userId),
            eq(idempotencyKeys.operation, "place_order"),
            eq(idempotencyKeys.key, params.idempotency_key)
          )
        )
        .limit(1);
      if (existingKey) {
        if (existingKey.requestHash !== requestHash) {
          throw new TwiggyError({
            code: "INVALID_ARGUMENT",
            message: "Idempotency key already used with a different confirmation."
          });
        }
        return existingKey.responseJson as unknown as OrderView;
      }
    }

    // Step 1: Global lock order — profile -> address -> confirmation -> cart -> restaurant -> dishes
    const [profile] = await tx
      .select()
      .from(profiles)
      .where(eq(profiles.userId, userId))
      .for("update");
    if (!profile) throw new TwiggyError({ code: "NOT_FOUND", message: "Profile not found." });

    const [addr] = await tx
      .select()
      .from(addresses)
      .where(and(eq(addresses.userId, userId), eq(addresses.isDefault, true)))
      .for("update");
    if (!addr) throw new TwiggyError({ code: "NOT_FOUND", message: "Address not found." });

    const [preview] = await tx
      .select()
      .from(checkoutPreviews)
      .where(
        and(
          eq(checkoutPreviews.confirmationHash, confirmationHash),
          eq(checkoutPreviews.userId, userId)
        )
      )
      .for("update");

    if (!preview) {
      throw new TwiggyError({
        code: "CONFIRMATION_REQUIRED",
        message: "Valid checkout confirmation not found for this user.",
        suggestedAction: "Call preview_order to obtain a valid confirmation_id."
      });
    }
    if (preview.usedAt) {
      throw new TwiggyError({
        code: "CONFIRMATION_USED",
        message: "This confirmation_id has already been consumed.",
        suggestedAction: "Create a new order preview or view your order history."
      });
    }
    if (preview.invalidatedAt) {
      throw new TwiggyError({
        code: "STALE_QUOTE",
        message: "This confirmation was invalidated by a cart, profile, or address change.",
        suggestedAction: "Call preview_order again to get an updated quote."
      });
    }
    if (preview.expiresAt.getTime() <= now.getTime()) {
      throw new TwiggyError({
        code: "CONFIRMATION_EXPIRED",
        message: "This confirmation expired. Please generate a fresh preview_order.",
        suggestedAction: "Call preview_order again."
      });
    }
    if (preview.stage === "HIGH_SPEND_REVIEW") {
      throw new TwiggyError({
        code: "HIGH_SPEND_APPROVAL_REQUIRED",
        message:
          "Orders above ₹2,000 require a second explicit approval step. Call preview_order with prior_confirmation_id and acknowledge_high_spend=true after confirming the high total with the user.",
        suggestedAction: "Show the exact total to the user and complete stage-2 confirmation."
      });
    }

    const [cart] = await tx
      .select()
      .from(carts)
      .where(and(eq(carts.id, preview.cartId), eq(carts.userId, userId)))
      .for("update");
    if (!cart || cart.status !== "ACTIVE") {
      throw new TwiggyError({
        code: "STALE_QUOTE",
        message: "The cart associated with this confirmation is no longer active."
      });
    }
    if (cart.version !== preview.cartVersion) {
      throw new TwiggyError({
        code: "STALE_QUOTE",
        message: "Cart changed since this quote was created. Please preview again."
      });
    }

    const lineRows = await tx
      .select({ dishId: cartItems.dishId, quantity: cartItems.quantity })
      .from(cartItems)
      .where(eq(cartItems.cartId, cart.id))
      .orderBy(asc(cartItems.dishId));

    if (lineRows.length === 0 || !cart.restaurantId) {
      throw new TwiggyError({ code: "CART_EMPTY", message: "Cart is empty." });
    }

    const [rest] = await tx
      .select({
        id: restaurants.id,
        name: restaurants.name,
        city: restaurants.city,
        cuisine: restaurants.cuisine,
        lat: restaurants.lat,
        lng: restaurants.lng,
        openHours: restaurants.openHours,
        isOpen: restaurants.isOpen,
        catalogVersion: restaurants.catalogVersion
      })
      .from(restaurants)
      .where(eq(restaurants.id, cart.restaurantId))
      .for("update");
    if (!rest) throw new TwiggyError({ code: "NOT_FOUND", message: "Restaurant not found." });

    const dishIds = lineRows.map((l) => l.dishId).sort();
    const dishRows = await tx
      .select()
      .from(dishes)
      .where(inArray(dishes.id, dishIds))
      .orderBy(asc(dishes.id))
      .for("update");
    const dishMap = new Map(dishRows.map((d) => [d.id, d]));

    const policyLines = lineRows.map((l) => {
      const d = dishMap.get(l.dishId);
      if (!d)
        throw new TwiggyError({
          code: "STALE_QUOTE",
          message: `Dish '${l.dishId}' no longer exists.`
        });
      return {
        quantity: l.quantity,
        dish: {
          id: d.id,
          restaurantId: d.restaurantId,
          name: d.name,
          vegType: d.vegType as VegType,
          jainFriendly: d.jainFriendly,
          spiceLevel: d.spiceLevel,
          allergens: d.allergens,
          pricePaise: d.pricePaise,
          prepMinutes: d.prepMinutes,
          rating: d.rating
        }
      };
    });

    const constraints = normalizeConstraints(cart.constraintSnapshot);
    const decision = validateCart(
      policyLines,
      {
        id: rest.id,
        name: rest.name,
        city: rest.city as City,
        cuisine: rest.cuisine as Cuisine,
        lat: rest.lat,
        lng: rest.lng,
        openHours: rest.openHours,
        isOpen: rest.isOpen
      },
      {
        diet: profile.diet as Diet,
        allergens: profile.allergens,
        defaultBudgetPaise: profile.defaultBudgetPaise,
        city: addr.city as City,
        version: profile.version
      },
      { city: addr.city as City, lat: addr.lat, lng: addr.lng, version: addr.version },
      constraints,
      config.simulatorSpeedKph,
      now.toISOString()
    );

    if (!decision.allowed) {
      const primary = decision.violations[0]!;
      throw new TwiggyError({
        code: primary.code === "RESTAURANT_CLOSED" ? "RESTAURANT_CLOSED" : primary.code,
        message: primary.message,
        details: { violations: decision.violations }
      });
    }

    const totals = calculateCartTotals(
      policyLines.map((l) => ({ unitPricePaise: l.dish.pricePaise, quantity: l.quantity }))
    );
    const eta = estimateCartETA(
      policyLines.map((l) => l.dish.prepMinutes),
      rest,
      addr,
      config.simulatorSpeedKph
    );

    const reconstructedSnapshot: CanonicalSnapshot = {
      user_id: userId,
      cart_id: cart.id,
      cart_version: cart.version,
      profile_version: profile.version,
      profile_diet: profile.diet as Diet,
      profile_allergens: [...profile.allergens].sort(),
      profile_budget_paise: profile.defaultBudgetPaise,
      address_id: addr.id,
      address_version: addr.version,
      address_city: addr.city as City,
      address_lat: addr.lat,
      address_lng: addr.lng,
      restaurant_id: rest.id,
      restaurant_city: rest.city as City,
      restaurant_is_open: rest.isOpen,
      catalog_version: rest.catalogVersion,
      items: policyLines.map((l) => ({
        dish_id: l.dish.id,
        name: l.dish.name,
        veg_type: l.dish.vegType,
        jain_friendly: l.dish.jainFriendly,
        allergens: [...l.dish.allergens].sort(),
        quantity: l.quantity,
        unit_price_paise: l.dish.pricePaise,
        prep_minutes: l.dish.prepMinutes
      })),
      subtotal_paise: totals.subtotalPaise,
      delivery_fee_paise: totals.deliveryFeePaise,
      taxes_paise: totals.taxesPaise,
      total_paise: totals.totalPaise,
      eta_minutes: eta.etaMinutes,
      distance_km: eta.distanceKm,
      effective_budget_paise: decision.effectiveBudgetPaise,
      effective_budget_exclusive: decision.effectiveBudgetExclusive,
      effective_max_eta_minutes: decision.effectiveMaxEtaMinutes
    };

    const reconstructedHash = canonicalJsonHash(reconstructedSnapshot);
    if (reconstructedHash !== preview.snapshotHash) {
      throw new TwiggyError({
        code: "STALE_QUOTE",
        message:
          "Price, menu, profile, address, or restaurant state changed after preview. Please preview again.",
        suggestedAction: "Call preview_order for a fresh confirmation_id."
      });
    }

    // Re-check high-spend invariant defense-in-depth
    if (
      isHighSpendPaise(totals.totalPaise, config.highSpendThresholdPaise) &&
      preview.stage !== "HIGH_SPEND_APPROVED"
    ) {
      throw new TwiggyError({
        code: "HIGH_SPEND_APPROVAL_REQUIRED",
        message: "High-spend order (>₹2,000) requires stage-2 approval."
      });
    }

    // Insert immutable order + items + PLACED event
    const nextTransitionAt = new Date(now.getTime() + FIRST_TRANSITION_MS);
    const [createdOrder] = await tx
      .insert(orders)
      .values({
        userId,
        restaurantId: rest.id,
        restaurantName: rest.name,
        sourceCartId: cart.id,
        confirmationRef: confirmationHash,
        deliveryCity: addr.city,
        deliveryAddressLabel: addr.label,
        deliveryAddressLine: addr.addressLine,
        deliveryLat: addr.lat,
        deliveryLng: addr.lng,
        subtotalPaise: totals.subtotalPaise,
        deliveryFeePaise: totals.deliveryFeePaise,
        taxesPaise: totals.taxesPaise,
        totalPaise: totals.totalPaise,
        etaMinutes: eta.etaMinutes,
        distanceKm: eta.distanceKm,
        status: "PLACED",
        nextTransitionAt,
        createdAt: now,
        updatedAt: now
      })
      .returning();
    if (!createdOrder) throw new Error("Failed to insert order");

    const insertedItems = await tx
      .insert(orderItems)
      .values(
        policyLines.map((l) => ({
          orderId: createdOrder.id,
          dishId: l.dish.id,
          name: l.dish.name,
          vegType: l.dish.vegType,
          jainFriendly: l.dish.jainFriendly,
          allergens: [...l.dish.allergens].sort(),
          quantity: l.quantity,
          unitPricePaise: l.dish.pricePaise,
          lineTotalPaise: l.dish.pricePaise * l.quantity
        }))
      )
      .returning();

    const [placedEvent] = await tx
      .insert(orderEvents)
      .values({
        orderId: createdOrder.id,
        sequence: 1,
        status: "PLACED",
        plannedAt: now,
        occurredAt: now,
        note: "Order received by Twiggy simulator."
      })
      .returning();

    // Mark confirmation used and cart checked out; invalidate sibling confirmations
    await tx
      .update(checkoutPreviews)
      .set({ usedAt: now, orderId: createdOrder.id })
      .where(eq(checkoutPreviews.confirmationHash, confirmationHash));

    await tx
      .update(checkoutPreviews)
      .set({ invalidatedAt: now })
      .where(
        and(
          eq(checkoutPreviews.cartId, cart.id),
          ne(checkoutPreviews.confirmationHash, confirmationHash),
          isNull(checkoutPreviews.usedAt),
          isNull(checkoutPreviews.invalidatedAt)
        )
      );

    await tx
      .update(carts)
      .set({ status: "CHECKED_OUT", updatedAt: now })
      .where(eq(carts.id, cart.id));

    // Create a fresh empty active cart so subsequent calls have one ready
    await tx.insert(carts).values({
      userId,
      addressId: addr.id,
      version: 0,
      status: "ACTIVE",
      constraintSnapshot: {}
    });

    const view = formatOrderView(createdOrder, insertedItems, placedEvent ? [placedEvent] : []);
    if (params.idempotency_key) {
      await tx.insert(idempotencyKeys).values({
        userId,
        operation: "place_order",
        key: params.idempotency_key,
        requestHash,
        responseJson: view as unknown as Record<string, unknown>
      });
    }
    return view;
  });
}
