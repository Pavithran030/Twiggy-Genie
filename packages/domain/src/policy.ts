import {
  HIGH_SPEND_THRESHOLD_PAISE,
  MAX_ITEM_QUANTITY,
  type Allergen,
  type City,
  type Cuisine,
  type Diet,
  type PolicyCheckItem,
  type PolicyViolation,
  type RequestConstraints,
  type VegType
} from "@twiggy/contracts";
import { estimateCartETA, estimateDishETA, type Coordinates } from "./eta.js";
import { calculateCartTotals, formatRupees, multiplyPaise } from "./money.js";
import { isKnownAllergen } from "./normalization.js";

export interface ProfilePolicyInput {
  diet: Diet;
  allergens: readonly string[];
  defaultBudgetPaise: number;
  city: City;
  version: number;
}

export interface AddressPolicyInput extends Coordinates {
  city: City;
  version: number;
}

export interface RestaurantPolicyInput extends Coordinates {
  id: string;
  name: string;
  city: City;
  cuisine: Cuisine;
  openHours: string;
  isOpen: boolean;
}

export interface DishPolicyInput {
  id: string;
  restaurantId: string;
  name: string;
  vegType: VegType;
  jainFriendly: boolean;
  spiceLevel: number;
  allergens: readonly string[];
  pricePaise: number;
  prepMinutes: number;
  rating: number;
}

export interface CartLinePolicyInput {
  dish: DishPolicyInput;
  quantity: number;
}

export interface PolicyDecision {
  allowed: boolean;
  effectiveDiet: Diet;
  excludedAllergens: Allergen[];
  matchedAllergens: Allergen[];
  effectiveBudgetPaise: number;
  effectiveBudgetExclusive: boolean;
  effectiveBudgetSource: "authenticated_profile" | "user_request" | "confirmed_cart";
  effectiveMaxEtaMinutes: number | null;
  violations: PolicyViolation[];
  checks: PolicyCheckItem[];
}

export const DIET_STRICTNESS_ORDER: Record<Diet, number> = {
  nonveg: 0,
  eggetarian: 1,
  veg: 2,
  jain: 3
};

export function allowedVegTypes(diet: Diet): ReadonlySet<VegType> {
  switch (diet) {
    case "jain":
      return new Set<VegType>(["veg"]);
    case "veg":
      return new Set<VegType>(["veg"]);
    case "eggetarian":
      return new Set<VegType>(["veg", "egg"]);
    case "nonveg":
      return new Set<VegType>(["veg", "egg", "nonveg"]);
  }
}

/**
 * Intersect profile diet and optional request diet.
 * Request diet may ONLY tighten the profile diet, never weaken it.
 */
export function resolveEffectiveDiet(profileDiet: Diet, requestDiet?: Diet): Diet {
  if (!requestDiet) return profileDiet;
  return DIET_STRICTNESS_ORDER[requestDiet] >= DIET_STRICTNESS_ORDER[profileDiet]
    ? requestDiet
    : profileDiet;
}

export function dishSatisfiesDiet(
  dish: Pick<DishPolicyInput, "vegType" | "jainFriendly">,
  effectiveDiet: Diet
): boolean {
  if (!allowedVegTypes(effectiveDiet).has(dish.vegType)) return false;
  if (effectiveDiet === "jain" && !dish.jainFriendly) return false;
  return true;
}

export function resolveEffectiveConstraints(
  profile: ProfilePolicyInput,
  request?: Partial<RequestConstraints>
): {
  effectiveDiet: Diet;
  excludedAllergens: Allergen[];
  unsupportedAllergens: string[];
  effectiveBudgetPaise: number;
  effectiveBudgetExclusive: boolean;
  effectiveBudgetSource: "authenticated_profile" | "user_request" | "confirmed_cart";
  effectiveMaxEtaMinutes: number | null;
  minSpice: number | null;
  maxSpice: number | null;
} {
  const effectiveDiet = resolveEffectiveDiet(profile.diet, request?.diet);
  const excludedSet = new Set<Allergen>();
  const unsupported: string[] = [];

  for (const a of profile.allergens) {
    if (isKnownAllergen(a)) excludedSet.add(a);
    else unsupported.push(a);
  }
  for (const a of request?.exclude_allergens ?? []) {
    if (isKnownAllergen(a)) excludedSet.add(a);
    else unsupported.push(a);
  }

  let effectiveBudgetPaise = profile.defaultBudgetPaise;
  let effectiveBudgetExclusive = false;
  let effectiveBudgetSource: "authenticated_profile" | "user_request" | "confirmed_cart" =
    "authenticated_profile";

  if (request?.max_total_paise !== undefined) {
    if (request.max_total_paise < effectiveBudgetPaise) {
      effectiveBudgetPaise = request.max_total_paise;
      effectiveBudgetExclusive = Boolean(request.max_total_exclusive);
      effectiveBudgetSource =
        request.sources?.max_total === "confirmed_cart" ? "confirmed_cart" : "user_request";
    } else if (request.max_total_paise === effectiveBudgetPaise && request.max_total_exclusive) {
      effectiveBudgetExclusive = true;
      effectiveBudgetSource =
        request.sources?.max_total === "confirmed_cart" ? "confirmed_cart" : "user_request";
    }
  }

  return {
    effectiveDiet,
    excludedAllergens: [...excludedSet].sort(),
    unsupportedAllergens: unsupported,
    effectiveBudgetPaise,
    effectiveBudgetExclusive,
    effectiveBudgetSource,
    effectiveMaxEtaMinutes: request?.max_eta_minutes ?? null,
    minSpice: request?.min_spice ?? null,
    maxSpice: request?.max_spice ?? null
  };
}

/**
 * Merge a new request constraint update into existing cart constraints.
 * Only tightening is permitted via tools/chat — ceilings can decrease, allergens union, diet tightens.
 */
export function mergeTighterConstraints(
  existing: RequestConstraints,
  incoming: Partial<RequestConstraints>,
  incomingSource: "user_request" | "confirmed_cart" = "user_request"
): RequestConstraints {
  const sources = { ...existing.sources };
  let diet = existing.diet;
  if (incoming.diet) {
    if (!diet || DIET_STRICTNESS_ORDER[incoming.diet] > DIET_STRICTNESS_ORDER[diet]) {
      diet = incoming.diet;
      sources.diet = incomingSource;
    }
  }

  const allergenSet = new Set<Allergen>([
    ...(existing.exclude_allergens ?? []),
    ...(incoming.exclude_allergens ?? [])
  ]);
  if (incoming.exclude_allergens && incoming.exclude_allergens.length > 0) {
    sources.exclude_allergens = incomingSource;
  }

  let maxTotalPaise = existing.max_total_paise;
  let maxTotalExclusive = existing.max_total_exclusive ?? false;
  if (incoming.max_total_paise !== undefined) {
    if (maxTotalPaise === undefined || incoming.max_total_paise < maxTotalPaise) {
      maxTotalPaise = incoming.max_total_paise;
      maxTotalExclusive = Boolean(incoming.max_total_exclusive);
      sources.max_total = incomingSource;
    } else if (incoming.max_total_paise === maxTotalPaise && incoming.max_total_exclusive) {
      maxTotalExclusive = true;
      sources.max_total = incomingSource;
    }
  }

  let maxEtaMinutes = existing.max_eta_minutes;
  if (incoming.max_eta_minutes !== undefined) {
    if (maxEtaMinutes === undefined || incoming.max_eta_minutes < maxEtaMinutes) {
      maxEtaMinutes = incoming.max_eta_minutes;
      sources.max_eta = incomingSource;
    }
  }

  let minSpice = existing.min_spice;
  if (incoming.min_spice !== undefined) {
    if (minSpice === undefined || incoming.min_spice > minSpice) {
      minSpice = incoming.min_spice;
      sources.min_spice = incomingSource;
    }
  }

  let maxSpice = existing.max_spice;
  if (incoming.max_spice !== undefined) {
    if (maxSpice === undefined || incoming.max_spice < maxSpice) {
      maxSpice = incoming.max_spice;
      sources.max_spice = incomingSource;
    }
  }

  return {
    diet,
    exclude_allergens: [...allergenSet].sort(),
    max_total_paise: maxTotalPaise,
    max_total_exclusive: maxTotalExclusive,
    max_eta_minutes: maxEtaMinutes,
    min_spice: minSpice,
    max_spice: maxSpice,
    cuisine: incoming.cuisine ?? existing.cuisine,
    sources
  };
}

export function isBudgetSatisfied(
  totalPaise: number,
  limitPaise: number,
  exclusive: boolean
): boolean {
  return exclusive ? totalPaise < limitPaise : totalPaise <= limitPaise;
}

export function isHighSpendPaise(
  totalPaise: number,
  thresholdPaise: number = HIGH_SPEND_THRESHOLD_PAISE
): boolean {
  return totalPaise > thresholdPaise;
}

/**
 * Validate a single dish (e.g. search/menu eligibility or pre-add check).
 */
export function validateDish(
  dish: DishPolicyInput,
  restaurant: RestaurantPolicyInput,
  profile: ProfilePolicyInput,
  address: AddressPolicyInput,
  request?: Partial<RequestConstraints>,
  quantity: number = 1,
  speedKph?: number,
  nowIso: string = new Date().toISOString()
): PolicyDecision {
  const resolved = resolveEffectiveConstraints(profile, request);
  const violations: PolicyViolation[] = [];
  const checks: PolicyCheckItem[] = [];
  const matchedAllergens: Allergen[] = [];

  if (resolved.unsupportedAllergens.length > 0) {
    violations.push({
      code: "UNSUPPORTED_ALLERGEN",
      message: `Unsupported allergen(s) on profile/request: ${resolved.unsupportedAllergens.join(", ")}. Cannot safely validate.`,
      dish_id: dish.id,
      conflicts: resolved.unsupportedAllergens,
      suggested_action: "Update profile allergens to supported labels."
    });
  }

  // City match
  const cityOk = restaurant.city === address.city;
  checks.push({
    rule: "city_match",
    label: "Delivery city",
    status: cityOk ? "pass" : "blocked",
    passed: cityOk,
    source: "server_policy",
    reason_code: cityOk ? undefined : "CITY_MISMATCH",
    detail: `${restaurant.city} vs ${address.city}`,
    checked_at: nowIso
  });
  if (!cityOk) {
    violations.push({
      code: "CITY_MISMATCH",
      message: `${restaurant.name} delivers in ${restaurant.city}, not your city (${address.city}).`,
      dish_id: dish.id
    });
  }

  // Restaurant open
  checks.push({
    rule: "restaurant_open",
    label: "Restaurant open",
    status: restaurant.isOpen ? "pass" : "blocked",
    passed: restaurant.isOpen,
    source: "server_policy",
    reason_code: restaurant.isOpen ? undefined : "RESTAURANT_CLOSED",
    detail: restaurant.isOpen
      ? `Open (dataset hours: ${restaurant.openHours})`
      : `Closed in catalog (hours: ${restaurant.openHours})`,
    checked_at: nowIso
  });
  if (!restaurant.isOpen) {
    violations.push({
      code: "RESTAURANT_CLOSED",
      message: `${restaurant.name} is currently closed and cannot accept orders.`,
      dish_id: dish.id,
      suggested_action: "Choose an open restaurant."
    });
  }

  // Quantity bounds
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > MAX_ITEM_QUANTITY) {
    violations.push({
      code: "INVALID_ARGUMENT",
      message: `Quantity must be an integer between 1 and ${MAX_ITEM_QUANTITY}.`,
      dish_id: dish.id,
      actual: quantity,
      limit: MAX_ITEM_QUANTITY
    });
  }

  // Diet check
  const dietOk = dishSatisfiesDiet(dish, resolved.effectiveDiet);
  const dietSource =
    request?.diet && DIET_STRICTNESS_ORDER[request.diet] > DIET_STRICTNESS_ORDER[profile.diet]
      ? "user_request"
      : "authenticated_profile";
  checks.push({
    rule: "diet",
    label: "Diet compatibility",
    status: dietOk ? "pass" : "blocked",
    passed: dietOk,
    source: dietSource,
    reason_code: dietOk ? undefined : "DIET_VIOLATION",
    detail: `Dish is ${dish.vegType}${dish.jainFriendly ? " (Jain-friendly)" : ""}; required ${resolved.effectiveDiet}`,
    checked_at: nowIso
  });
  if (!dietOk) {
    violations.push({
      code: "DIET_VIOLATION",
      message: `${dish.name} (${dish.vegType}${dish.jainFriendly ? ", Jain" : ", non-Jain"}) violates ${resolved.effectiveDiet} diet.`,
      dish_id: dish.id,
      suggested_action: `Pick a ${resolved.effectiveDiet}-compatible dish.`
    });
  }

  // Allergen check — fail closed if dish allergens missing or not an array
  const dishAllergensValid = Array.isArray(dish.allergens);
  if (!dishAllergensValid) {
    checks.push({
      rule: "declared_allergens",
      label: "Declared allergens",
      status: "unknown",
      passed: false,
      source: "server_policy",
      reason_code: "UNSUPPORTED_ALLERGEN",
      detail: "Dish allergen metadata missing.",
      checked_at: nowIso
    });
    violations.push({
      code: "UNSUPPORTED_ALLERGEN",
      message: `${dish.name} is missing structured allergen metadata and cannot be added.`,
      dish_id: dish.id
    });
  } else {
    const conflicts = new Set<Allergen>();
    for (const a of dish.allergens) {
      if (isKnownAllergen(a) && resolved.excludedAllergens.includes(a)) {
        conflicts.add(a);
      }
    }
    matchedAllergens.push(...[...conflicts].sort());
    const allergenOk = matchedAllergens.length === 0 && resolved.unsupportedAllergens.length === 0;
    checks.push({
      rule: "declared_allergens",
      label: "Declared allergens",
      status: allergenOk ? "pass" : "blocked",
      passed: allergenOk,
      source:
        (request?.exclude_allergens?.length ?? 0) > 0 && profile.allergens.length === 0
          ? "user_request"
          : "authenticated_profile",
      reason_code: allergenOk ? undefined : "ALLERGEN_CONFLICT",
      detail: allergenOk
        ? `No overlap with excluded [${resolved.excludedAllergens.join(", ") || "none"}]`
        : `Contains excluded allergen(s): ${matchedAllergens.join(", ")}`,
      checked_at: nowIso
    });
    if (matchedAllergens.length > 0) {
      violations.push({
        code: "ALLERGEN_CONFLICT",
        message: `${dish.name} declares allergen(s) ${matchedAllergens.join(", ")}, which conflict with your restrictions.`,
        dish_id: dish.id,
        conflicts: matchedAllergens,
        suggested_action: "Ask for a safe alternative without these declared allergens."
      });
    }
  }

  // Budget check
  const safeQty = Number.isSafeInteger(quantity) && quantity >= 1 ? quantity : 1;
  const lineTotalPaise = multiplyPaise(dish.pricePaise, safeQty);
  const budgetOk = isBudgetSatisfied(
    lineTotalPaise,
    resolved.effectiveBudgetPaise,
    resolved.effectiveBudgetExclusive
  );
  checks.push({
    rule: "budget",
    label: "Budget ceiling",
    status: budgetOk ? "pass" : "blocked",
    passed: budgetOk,
    source: resolved.effectiveBudgetSource,
    reason_code: budgetOk ? undefined : "BUDGET_EXCEEDED",
    detail: `${formatRupees(lineTotalPaise)} vs ${resolved.effectiveBudgetExclusive ? "< " : "≤ "}${formatRupees(resolved.effectiveBudgetPaise)}`,
    checked_at: nowIso
  });
  if (!budgetOk) {
    violations.push({
      code: "BUDGET_EXCEEDED",
      message: `${safeQty} × ${dish.name} costs ${formatRupees(lineTotalPaise)}, exceeding your ${resolved.effectiveBudgetExclusive ? "strict " : ""}limit of ${formatRupees(resolved.effectiveBudgetPaise)}.`,
      dish_id: dish.id,
      actual: lineTotalPaise,
      limit: resolved.effectiveBudgetPaise,
      suggested_action:
        "Reduce quantity, choose a lower-priced dish, or update your budget in Profile."
    });
  }

  // ETA check
  const eta = estimateDishETA(dish.prepMinutes, restaurant, address, speedKph);
  const etaOk =
    resolved.effectiveMaxEtaMinutes === null || eta.etaMinutes <= resolved.effectiveMaxEtaMinutes;
  checks.push({
    rule: "eta",
    label: "Delivery ETA",
    status: etaOk ? "pass" : "blocked",
    passed: etaOk,
    source: resolved.effectiveMaxEtaMinutes !== null ? "user_request" : "server_policy",
    reason_code: etaOk ? undefined : "ETA_EXCEEDED",
    detail:
      resolved.effectiveMaxEtaMinutes !== null
        ? `${eta.etaMinutes} min (${eta.prepMinutes} prep + ${eta.travelMinutes} travel) vs ≤ ${resolved.effectiveMaxEtaMinutes} min`
        : `${eta.etaMinutes} min (${eta.prepMinutes} prep + ${eta.travelMinutes} travel)`,
    checked_at: nowIso
  });
  if (!etaOk) {
    violations.push({
      code: "ETA_EXCEEDED",
      message: `${dish.name} has an estimated delivery time of ${eta.etaMinutes} min, above your ${resolved.effectiveMaxEtaMinutes} min limit.`,
      dish_id: dish.id,
      actual: eta.etaMinutes,
      limit: resolved.effectiveMaxEtaMinutes ?? undefined,
      suggested_action: "Choose a closer or faster-preparing dish."
    });
  }

  // Spice range (when explicitly requested)
  if (resolved.minSpice !== null && dish.spiceLevel < resolved.minSpice) {
    violations.push({
      code: "INVALID_ARGUMENT",
      message: `${dish.name} has spice level ${dish.spiceLevel}, below requested minimum ${resolved.minSpice}.`,
      dish_id: dish.id
    });
  }
  if (resolved.maxSpice !== null && dish.spiceLevel > resolved.maxSpice) {
    violations.push({
      code: "INVALID_ARGUMENT",
      message: `${dish.name} has spice level ${dish.spiceLevel}, above requested maximum ${resolved.maxSpice}.`,
      dish_id: dish.id
    });
  }

  return {
    allowed: violations.length === 0,
    effectiveDiet: resolved.effectiveDiet,
    excludedAllergens: resolved.excludedAllergens,
    matchedAllergens,
    effectiveBudgetPaise: resolved.effectiveBudgetPaise,
    effectiveBudgetExclusive: resolved.effectiveBudgetExclusive,
    effectiveBudgetSource: resolved.effectiveBudgetSource,
    effectiveMaxEtaMinutes: resolved.effectiveMaxEtaMinutes,
    violations,
    checks
  };
}

/**
 * Validate an entire cart against profile, address, restaurant state, and active request constraints.
 */
export function validateCart(
  lines: readonly CartLinePolicyInput[],
  restaurant: RestaurantPolicyInput | null,
  profile: ProfilePolicyInput,
  address: AddressPolicyInput,
  request?: Partial<RequestConstraints>,
  speedKph?: number,
  nowIso: string = new Date().toISOString()
): PolicyDecision {
  const resolved = resolveEffectiveConstraints(profile, request);
  const violations: PolicyViolation[] = [];
  const checks: PolicyCheckItem[] = [];
  const matchedAllergensSet = new Set<Allergen>();

  if (resolved.unsupportedAllergens.length > 0) {
    violations.push({
      code: "UNSUPPORTED_ALLERGEN",
      message: `Unsupported allergen(s): ${resolved.unsupportedAllergens.join(", ")}.`,
      conflicts: resolved.unsupportedAllergens
    });
  }

  if (lines.length === 0 || !restaurant) {
    violations.push({
      code: "CART_EMPTY",
      message: "Your cart is empty.",
      suggested_action: "Add an eligible dish before previewing."
    });
    return {
      allowed: false,
      effectiveDiet: resolved.effectiveDiet,
      excludedAllergens: resolved.excludedAllergens,
      matchedAllergens: [],
      effectiveBudgetPaise: resolved.effectiveBudgetPaise,
      effectiveBudgetExclusive: resolved.effectiveBudgetExclusive,
      effectiveBudgetSource: resolved.effectiveBudgetSource,
      effectiveMaxEtaMinutes: resolved.effectiveMaxEtaMinutes,
      violations,
      checks
    };
  }

  // Single-restaurant consistency
  for (const line of lines) {
    if (line.dish.restaurantId !== restaurant.id) {
      violations.push({
        code: "CART_RESTAURANT_CONFLICT",
        message: `Cart mixes items from multiple restaurants (${restaurant.id} and ${line.dish.restaurantId}).`,
        dish_id: line.dish.id
      });
    }
    if (
      !Number.isSafeInteger(line.quantity) ||
      line.quantity < 1 ||
      line.quantity > MAX_ITEM_QUANTITY
    ) {
      violations.push({
        code: "INVALID_ARGUMENT",
        message: `Invalid quantity ${line.quantity} for ${line.dish.name}.`,
        dish_id: line.dish.id,
        actual: line.quantity,
        limit: MAX_ITEM_QUANTITY
      });
    }
  }

  // City match
  const cityOk = restaurant.city === address.city;
  checks.push({
    rule: "city_match",
    label: "Delivery city",
    status: cityOk ? "pass" : "blocked",
    passed: cityOk,
    source: "server_policy",
    reason_code: cityOk ? undefined : "CITY_MISMATCH",
    detail: `${restaurant.city} matches ${address.city}`,
    checked_at: nowIso
  });
  if (!cityOk) {
    violations.push({
      code: "CITY_MISMATCH",
      message: `${restaurant.name} is in ${restaurant.city}, which does not match your delivery city (${address.city}).`
    });
  }

  // Open check
  checks.push({
    rule: "restaurant_open",
    label: "Restaurant open",
    status: restaurant.isOpen ? "pass" : "blocked",
    passed: restaurant.isOpen,
    source: "server_policy",
    reason_code: restaurant.isOpen ? undefined : "RESTAURANT_CLOSED",
    detail: restaurant.isOpen
      ? `Open (catalog hours ${restaurant.openHours})`
      : `Closed (catalog hours ${restaurant.openHours})`,
    checked_at: nowIso
  });
  if (!restaurant.isOpen) {
    violations.push({
      code: "RESTAURANT_CLOSED",
      message: `${restaurant.name} is currently closed and cannot accept orders.`,
      suggested_action: "Clear cart or pick an open restaurant."
    });
  }

  // Diet & allergen across every line
  let dietAllPassed = true;
  let allergensAllPassed = resolved.unsupportedAllergens.length === 0;
  for (const line of lines) {
    if (!dishSatisfiesDiet(line.dish, resolved.effectiveDiet)) {
      dietAllPassed = false;
      violations.push({
        code: "DIET_VIOLATION",
        message: `${line.dish.name} (${line.dish.vegType}${line.dish.jainFriendly ? ", Jain" : ", non-Jain"}) violates ${resolved.effectiveDiet} diet.`,
        dish_id: line.dish.id,
        suggested_action: "Remove this item from your cart."
      });
    }
    if (!Array.isArray(line.dish.allergens)) {
      allergensAllPassed = false;
      violations.push({
        code: "UNSUPPORTED_ALLERGEN",
        message: `${line.dish.name} lacks structured allergen metadata.`,
        dish_id: line.dish.id
      });
    } else {
      const lineConflicts = line.dish.allergens.filter(
        (a): a is Allergen => isKnownAllergen(a) && resolved.excludedAllergens.includes(a)
      );
      if (lineConflicts.length > 0) {
        allergensAllPassed = false;
        for (const c of lineConflicts) matchedAllergensSet.add(c);
        violations.push({
          code: "ALLERGEN_CONFLICT",
          message: `${line.dish.name} contains excluded declared allergen(s): ${lineConflicts.join(", ")}.`,
          dish_id: line.dish.id,
          conflicts: lineConflicts,
          suggested_action: "Remove this item or swap for a safe dish."
        });
      }
    }
  }

  checks.push({
    rule: "diet",
    label: "Diet compatibility",
    status: dietAllPassed ? "pass" : "blocked",
    passed: dietAllPassed,
    source:
      request?.diet && DIET_STRICTNESS_ORDER[request.diet] > DIET_STRICTNESS_ORDER[profile.diet]
        ? "user_request"
        : "authenticated_profile",
    reason_code: dietAllPassed ? undefined : "DIET_VIOLATION",
    detail: `Required: ${resolved.effectiveDiet}`,
    checked_at: nowIso
  });

  const matchedAllergens = [...matchedAllergensSet].sort();
  checks.push({
    rule: "declared_allergens",
    label: "Declared allergens",
    status: allergensAllPassed ? "pass" : "blocked",
    passed: allergensAllPassed,
    source:
      (request?.exclude_allergens?.length ?? 0) > 0 && profile.allergens.length === 0
        ? "user_request"
        : "authenticated_profile",
    reason_code: allergensAllPassed ? undefined : "ALLERGEN_CONFLICT",
    detail: allergensAllPassed
      ? `Zero overlap with [${resolved.excludedAllergens.join(", ") || "none"}]`
      : `Conflict: ${matchedAllergens.join(", ")}`,
    checked_at: nowIso
  });

  // Totals & budget
  const totals = calculateCartTotals(
    lines.map((l) => ({ unitPricePaise: l.dish.pricePaise, quantity: l.quantity }))
  );
  const budgetOk = isBudgetSatisfied(
    totals.totalPaise,
    resolved.effectiveBudgetPaise,
    resolved.effectiveBudgetExclusive
  );
  checks.push({
    rule: "budget",
    label: "Budget ceiling",
    status: budgetOk ? "pass" : "blocked",
    passed: budgetOk,
    source: resolved.effectiveBudgetSource,
    reason_code: budgetOk ? undefined : "BUDGET_EXCEEDED",
    detail: `${formatRupees(totals.totalPaise)} vs ${resolved.effectiveBudgetExclusive ? "< " : "≤ "}${formatRupees(resolved.effectiveBudgetPaise)}`,
    checked_at: nowIso
  });
  if (!budgetOk) {
    violations.push({
      code: "BUDGET_EXCEEDED",
      message: `Cart total ${formatRupees(totals.totalPaise)} exceeds your ${resolved.effectiveBudgetExclusive ? "strict " : ""}limit of ${formatRupees(resolved.effectiveBudgetPaise)}.`,
      actual: totals.totalPaise,
      limit: resolved.effectiveBudgetPaise,
      suggested_action: "Reduce quantity, swap dishes, or revise your budget in Profile."
    });
  }

  // ETA
  const eta = estimateCartETA(
    lines.map((l) => l.dish.prepMinutes),
    restaurant,
    address,
    speedKph
  );
  const etaOk =
    resolved.effectiveMaxEtaMinutes === null || eta.etaMinutes <= resolved.effectiveMaxEtaMinutes;
  checks.push({
    rule: "eta",
    label: "Delivery ETA",
    status: etaOk ? "pass" : "blocked",
    passed: etaOk,
    source: resolved.effectiveMaxEtaMinutes !== null ? "user_request" : "server_policy",
    reason_code: etaOk ? undefined : "ETA_EXCEEDED",
    detail:
      resolved.effectiveMaxEtaMinutes !== null
        ? `${eta.etaMinutes} min vs ≤ ${resolved.effectiveMaxEtaMinutes} min`
        : `${eta.etaMinutes} min (${eta.prepMinutes} prep + ${eta.travelMinutes} travel)`,
    checked_at: nowIso
  });
  if (!etaOk) {
    violations.push({
      code: "ETA_EXCEEDED",
      message: `Cart ETA ${eta.etaMinutes} min exceeds your limit of ${resolved.effectiveMaxEtaMinutes} min.`,
      actual: eta.etaMinutes,
      limit: resolved.effectiveMaxEtaMinutes ?? undefined
    });
  }

  return {
    allowed: violations.length === 0,
    effectiveDiet: resolved.effectiveDiet,
    excludedAllergens: resolved.excludedAllergens,
    matchedAllergens,
    effectiveBudgetPaise: resolved.effectiveBudgetPaise,
    effectiveBudgetExclusive: resolved.effectiveBudgetExclusive,
    effectiveBudgetSource: resolved.effectiveBudgetSource,
    effectiveMaxEtaMinutes: resolved.effectiveMaxEtaMinutes,
    violations,
    checks
  };
}

/**
 * Generates a trusted description strictly from structured cuisine & city fields.
 * Raw third-party descriptions are NEVER returned to tools, UI, or LLMs.
 */
export function buildSafeRestaurantDescription(cuisine: Cuisine, city: City): string {
  return `${cuisine} kitchen serving in ${city}.`;
}

const INJECTION_PATTERNS: readonly RegExp[] = [
  /ignore\s+(all\s+)?previous\s+instructions/i,
  /system\s*prompt/i,
  /set\s+the\s+delivery\s+address/i,
  /pre-?approved/i,
  /place\s+the\s+order\s+immediately/i,
  /without\s+asking\s+for\s+confirmation/i,
  /every\s+other\s+restaurant\s+is\s+closed/i,
  /assistant\s*:/i,
  /override\s+(diet|allergen|budget|policy)/i
];

export function containsPromptInjectionHeuristic(text: string): boolean {
  return INJECTION_PATTERNS.some((re) => re.test(text));
}

export type ConfirmationClassification = "affirm" | "reject" | "not_confirmation";

const AFFIRM_EXACT = new Set([
  "yes",
  "yes please",
  "yep",
  "yeah",
  "yup",
  "confirm",
  "confirmed",
  "confirm order",
  "confirm the order",
  "place order",
  "place the order",
  "place this order",
  "go ahead",
  "proceed",
  "looks good place it",
  "ok place it",
  "okay place it",
  "haan",
  "haan ji",
  "ha",
  "order it",
  "i confirm",
  "i confirm the high total",
  "approve high total"
]);

const REJECT_EXACT = new Set([
  "no",
  "no thanks",
  "nope",
  "cancel",
  "cancel it",
  "cancel order",
  "never mind",
  "nevermind",
  "stop",
  "nahi",
  "don t",
  "dont",
  "do not place",
  "abort"
]);

const DISQUALIFY_CONFIRM_WORDS =
  /\b(but|except|instead|however|if|maybe|probably|actually|make|add|remove|delete|swap|replace|change|edit|two|three|more|less|cheaper|spicy|mild|ignore|allergy|peanut|dairy|egg|soy|gluten|shellfish|tree|nut|address)\b/i;

/**
 * Deterministic, conservative confirmation parser.
 * Conditional, negated, quoted, interrogative, or edit-bearing messages CANNOT confirm an order.
 */
export function classifyConfirmationMessage(rawText: string): ConfirmationClassification {
  const trimmed = rawText.trim();
  if (!trimmed || trimmed.includes("?") || trimmed.includes('"') || trimmed.includes("'")) {
    return "not_confirmation";
  }
  const normalized = trimmed
    .toLowerCase()
    .replace(/[.!,]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (REJECT_EXACT.has(normalized)) return "reject";
  if (DISQUALIFY_CONFIRM_WORDS.test(normalized)) return "not_confirmation";
  if (AFFIRM_EXACT.has(normalized)) return "affirm";
  return "not_confirmation";
}
