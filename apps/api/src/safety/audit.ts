import { policyEvents, type TwiggyDb } from "@twiggy/db";
import { userPseudonym } from "./crypto.js";

export interface PolicyEventInput {
  traceId: string;
  userId?: string;
  surface: "mcp" | "rest" | "agent" | "simulator" | "auth";
  action: string;
  decision: "allow" | "block" | "error";
  reasonCode?: string;
  details?: Record<string, unknown>;
}

const REDACTED_KEYS = new Set([
  "token",
  "authorization",
  "password",
  "confirmation_id",
  "confirmationid",
  "email",
  "address_line",
  "raw_description"
]);

function sanitizeDetails(input?: Record<string, unknown>): Record<string, unknown> {
  if (!input) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (REDACTED_KEYS.has(k.toLowerCase())) {
      out[k] = "[REDACTED]";
    } else if (v && typeof v === "object" && !Array.isArray(v)) {
      out[k] = sanitizeDetails(v as Record<string, unknown>);
    } else {
      out[k] = v;
    }
  }
  return out;
}

export async function recordPolicyEvent(db: TwiggyDb, input: PolicyEventInput): Promise<void> {
  try {
    await db.insert(policyEvents).values({
      traceId: input.traceId,
      userPseudonym: input.userId ? userPseudonym(input.userId) : "anonymous",
      surface: input.surface,
      action: input.action,
      decision: input.decision,
      reasonCode: input.reasonCode ?? null,
      detailJson: sanitizeDetails(input.details)
    });
  } catch {
    // Audit logging must not crash commerce flows, though schema ensures reliability
  }
}
