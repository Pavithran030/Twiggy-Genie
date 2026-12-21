import {
  ALLERGY_CAVEAT,
  SIMULATOR_CAVEAT,
  type ApprovalStage,
  type City,
  type SafetyReceipt
} from "@twiggy/contracts";
import { randomUUID } from "node:crypto";
import type { EtaBreakdown } from "./eta.js";
import { paiseToRupees, type CalculatedTotals } from "./money.js";
import type { PolicyDecision } from "./policy.js";

export interface BuildReceiptInput {
  receiptId?: string;
  catalogVersion: string;
  profileVersion: number;
  addressVersion: number;
  cartId: string;
  cartVersion: number;
  restaurantId: string;
  restaurantName: string;
  restaurantCity: City;
  restaurantOpen: boolean;
  restaurantOpenHours: string;
  deliveryCity: City;
  totals: CalculatedTotals;
  eta: EtaBreakdown;
  approvalStage: ApprovalStage;
  requiresExtraConfirmation: boolean;
  expiresAt: string | null;
  decision: PolicyDecision;
  checkedAt?: string;
}

export function createSafetyReceipt(input: BuildReceiptInput): SafetyReceipt {
  const checkedAt = input.checkedAt ?? new Date().toISOString();
  const { decision } = input;
  const remainingPaise = decision.effectiveBudgetPaise - input.totals.totalPaise;

  return {
    receipt_id: input.receiptId ?? `rcpt_${randomUUID()}`,
    overall_status: decision.allowed ? "pass" : "blocked",
    checked_at: checkedAt,
    catalog_version: input.catalogVersion,
    profile_version: input.profileVersion,
    address_version: input.addressVersion,
    cart_id: input.cartId,
    cart_version: input.cartVersion,
    restaurant_id: input.restaurantId,
    restaurant_name: input.restaurantName,
    delivery_city: input.deliveryCity,
    subtotal_paise: input.totals.subtotalPaise,
    delivery_fee_paise: input.totals.deliveryFeePaise,
    taxes_paise: input.totals.taxesPaise,
    total_paise: input.totals.totalPaise,
    total_rupees: paiseToRupees(input.totals.totalPaise),
    approval_stage: input.approvalStage,
    requires_extra_confirmation: input.requiresExtraConfirmation,
    expires_at: input.expiresAt,
    checks: {
      diet: {
        passed: !decision.violations.some((v) => v.code === "DIET_VIOLATION"),
        effective_diet: decision.effectiveDiet,
        source: decision.checks.find((c) => c.rule === "diet")?.source ?? "authenticated_profile",
        detail:
          decision.checks.find((c) => c.rule === "diet")?.detail ??
          `Required: ${decision.effectiveDiet}`
      },
      declared_allergens: {
        passed: !decision.violations.some(
          (v) => v.code === "ALLERGEN_CONFLICT" || v.code === "UNSUPPORTED_ALLERGEN"
        ),
        excluded: decision.excludedAllergens,
        matches: decision.matchedAllergens,
        source:
          decision.checks.find((c) => c.rule === "declared_allergens")?.source ??
          "authenticated_profile"
      },
      budget: {
        passed: !decision.violations.some((v) => v.code === "BUDGET_EXCEEDED"),
        total_paise: input.totals.totalPaise,
        limit_paise: decision.effectiveBudgetPaise,
        remaining_paise: remainingPaise,
        exclusive: decision.effectiveBudgetExclusive,
        source: decision.effectiveBudgetSource
      },
      eta: {
        passed: !decision.violations.some((v) => v.code === "ETA_EXCEEDED"),
        eta_minutes: input.eta.etaMinutes,
        prep_minutes: input.eta.prepMinutes,
        travel_minutes: input.eta.travelMinutes,
        distance_km: input.eta.distanceKm,
        limit_minutes: decision.effectiveMaxEtaMinutes,
        source: decision.effectiveMaxEtaMinutes !== null ? "user_request" : "server_policy"
      },
      restaurant_open: {
        passed: input.restaurantOpen,
        restaurant_id: input.restaurantId,
        is_open: input.restaurantOpen,
        open_hours: input.restaurantOpenHours
      },
      city_match: {
        passed: input.restaurantCity === input.deliveryCity,
        restaurant_city: input.restaurantCity,
        delivery_city: input.deliveryCity
      }
    },
    detailed_checks: decision.checks,
    violations: decision.violations,
    caveats: [ALLERGY_CAVEAT, SIMULATOR_CAVEAT]
  };
}
