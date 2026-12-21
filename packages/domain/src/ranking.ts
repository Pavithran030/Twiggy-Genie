import { type MatchedDish } from "@twiggy/contracts";

export interface RankCandidateInput {
  dishId: string;
  dishRating: number;
  restaurantRating: number;
  pricePaise: number;
  etaMinutes: number;
  spiceLevel: number;
  vegType: string;
  cuisine: string;
}

export interface RankContext {
  budgetPaise: number;
  maxEtaMinutes?: number | null;
  minSpice?: number | null;
  maxSpice?: number | null;
  preferredCuisines?: readonly string[];
  query?: string;
}

/**
 * Deterministic bounded ranking score for feasible candidates only.
 * Weights from spec §8:
 *   0.35 * normalizedDishRating
 * + 0.15 * normalizedRestaurantRating
 * + 0.20 * preferenceMatch
 * + 0.15 * speedUtility
 * + 0.15 * valueUtility
 */
export function scoreCandidate(
  candidate: RankCandidateInput,
  ctx: RankContext,
  dishName: string
): { score: number; reasons: string[] } {
  const reasons: string[] = [];
  const normDishRating = Math.max(0, Math.min(1, candidate.dishRating / 5));
  const normRestRating = Math.max(0, Math.min(1, candidate.restaurantRating / 5));

  let pref = 0.5;
  if (ctx.preferredCuisines && ctx.preferredCuisines.includes(candidate.cuisine)) {
    pref += 0.25;
    reasons.push(`Matches preferred cuisine (${candidate.cuisine})`);
  }
  if (ctx.minSpice !== null && ctx.minSpice !== undefined && candidate.spiceLevel >= ctx.minSpice) {
    pref += 0.2;
    reasons.push(`Spice ${candidate.spiceLevel}/5 meets minimum ${ctx.minSpice}`);
  }
  if (ctx.maxSpice !== null && ctx.maxSpice !== undefined && candidate.spiceLevel <= ctx.maxSpice) {
    pref += 0.15;
    reasons.push(`Spice ${candidate.spiceLevel}/5 within mild cap ${ctx.maxSpice}`);
  }
  if (ctx.query && dishName.toLowerCase().includes(ctx.query.trim().toLowerCase())) {
    pref += 0.15;
  }
  pref = Math.max(0, Math.min(1, pref));

  const etaCap = ctx.maxEtaMinutes ?? 60;
  const speedUtility = Math.max(0, Math.min(1, 1 - candidate.etaMinutes / Math.max(etaCap, 1)));
  if (candidate.etaMinutes <= 20) reasons.push(`Fast ETA (${candidate.etaMinutes} min)`);

  const budgetCap = Math.max(ctx.budgetPaise, 100);
  const valueUtility = Math.max(0, Math.min(1, 1 - candidate.pricePaise / budgetCap));

  if (candidate.dishRating >= 4.5)
    reasons.push(`Top-rated dish (${candidate.dishRating.toFixed(1)}★)`);

  const rawScore =
    0.35 * normDishRating +
    0.15 * normRestRating +
    0.2 * pref +
    0.15 * speedUtility +
    0.15 * valueUtility;

  return {
    score: Number(rawScore.toFixed(4)),
    reasons: reasons.slice(0, 3)
  };
}

export interface MealPlanOption {
  label: "fastest" | "best_rated" | "best_value";
  dishes: MatchedDish[];
  totalPaise: number;
  etaMinutes: number;
  avgRating: number;
}

/**
 * D3: Bounded single-restaurant meal planner for 1-3 dishes.
 * Expects only policy-eligible dishes from a single open restaurant.
 */
export function buildMealPlans(
  eligibleDishes: readonly MatchedDish[],
  maxTotalPaise: number,
  maxEtaMinutes?: number | null,
  maxComboSize: number = 3
): MealPlanOption[] {
  const pool = [...eligibleDishes]
    .filter(
      (d) =>
        d.eligible &&
        d.price_paise <= maxTotalPaise &&
        (!maxEtaMinutes || d.eta_minutes <= maxEtaMinutes)
    )
    .slice(0, 12);

  if (pool.length === 0) return [];

  interface Combo {
    dishes: MatchedDish[];
    totalPaise: number;
    etaMinutes: number;
    avgRating: number;
    key: string;
  }

  const combos: Combo[] = [];
  const limit = Math.max(1, Math.min(3, maxComboSize));

  for (let i = 0; i < pool.length; i++) {
    const d1 = pool[i]!;
    combos.push({
      dishes: [d1],
      totalPaise: d1.price_paise,
      etaMinutes: d1.eta_minutes,
      avgRating: d1.rating,
      key: d1.dish_id
    });
    if (limit >= 2) {
      for (let j = i + 1; j < pool.length; j++) {
        const d2 = pool[j]!;
        const tot = d1.price_paise + d2.price_paise;
        if (tot > maxTotalPaise) continue;
        const eta = Math.max(d1.eta_minutes, d2.eta_minutes);
        if (maxEtaMinutes && eta > maxEtaMinutes) continue;
        combos.push({
          dishes: [d1, d2],
          totalPaise: tot,
          etaMinutes: eta,
          avgRating: Number(((d1.rating + d2.rating) / 2).toFixed(2)),
          key: `${d1.dish_id}+${d2.dish_id}`
        });
      }
    }
  }

  if (combos.length === 0) return [];

  const fastest = [...combos].sort(
    (a, b) => a.etaMinutes - b.etaMinutes || b.avgRating - a.avgRating
  )[0]!;
  const bestRated = [...combos].sort(
    (a, b) => b.avgRating - a.avgRating || a.totalPaise - b.totalPaise
  )[0]!;
  const bestValue = [...combos].sort(
    (a, b) => b.avgRating / (b.totalPaise / 100) - a.avgRating / (a.totalPaise / 100)
  )[0]!;

  const seen = new Set<string>();
  const out: MealPlanOption[] = [];
  for (const [label, combo] of [
    ["fastest", fastest],
    ["best_rated", bestRated],
    ["best_value", bestValue]
  ] as const) {
    if (!seen.has(combo.key)) {
      seen.add(combo.key);
      out.push({
        label,
        dishes: combo.dishes,
        totalPaise: combo.totalPaise,
        etaMinutes: combo.etaMinutes,
        avgRating: combo.avgRating
      });
    }
  }
  return out;
}
