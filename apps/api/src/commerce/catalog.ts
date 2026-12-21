import { eq, inArray } from "drizzle-orm";
import type {
  Allergen,
  City,
  Cuisine,
  Diet,
  MatchedDish,
  RequestConstraints,
  RestaurantSummary,
  VegType
} from "@twiggy/contracts";
import { dishes, restaurants, userPreferences, type TwiggyDb } from "@twiggy/db";
import {
  buildMealPlans,
  estimateDishETA,
  normalizeAllergens,
  normalizeTextForMatch,
  positiveRupeesToPaise,
  scoreCandidate,
  validateDish,
  type AddressPolicyInput,
  type MealPlanOption,
  type ProfilePolicyInput
} from "@twiggy/domain";
import { getProfileWithAddresses } from "../auth/service.js";
import { TwiggyError } from "../safety/errors.js";

function encodeCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ o: offset }), "utf8").toString("base64url");
}

function decodeCursor(cursor?: string): number {
  if (!cursor) return 0;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as { o?: unknown };
    if (typeof parsed.o === "number" && Number.isInteger(parsed.o) && parsed.o >= 0) {
      return parsed.o;
    }
  } catch {
    // fall through
  }
  throw new TwiggyError({
    code: "INVALID_ARGUMENT",
    message: "Invalid pagination cursor."
  });
}

function parseOptionalAllergens(raw?: readonly string[]): Allergen[] {
  if (!raw || raw.length === 0) return [];
  const norm = normalizeAllergens(raw);
  if (!norm.ok) {
    throw new TwiggyError({
      code: "UNSUPPORTED_ALLERGEN",
      message: `Unsupported allergen(s): ${norm.unsupported.join(", ")}`,
      details: { unsupported: norm.unsupported }
    });
  }
  return norm.allergens;
}

function tokenOverlapScore(query: string, candidate: string): number {
  const qTokens = normalizeTextForMatch(query)
    .split(" ")
    .filter((t) => t.length >= 2);
  if (qTokens.length === 0) return 0;
  const cNorm = normalizeTextForMatch(candidate);
  let hits = 0;
  for (const t of qTokens) {
    if (cNorm.includes(t)) hits++;
  }
  return hits / qTokens.length;
}

export async function loadPolicyContext(
  db: TwiggyDb,
  userId: string
): Promise<{
  profile: ProfilePolicyInput;
  address: AddressPolicyInput;
  addressId: string;
  addressLabel: string;
  addressLine: string;
  preferredCuisines: string[];
}> {
  const userProfile = await getProfileWithAddresses(db, userId);
  let preferredCuisines: string[] = [];
  if (userProfile.memory_opt_in) {
    const [pref] = await db
      .select({ favoriteCuisines: userPreferences.favoriteCuisines })
      .from(userPreferences)
      .where(eq(userPreferences.userId, userId))
      .limit(1);
    preferredCuisines = pref?.favoriteCuisines ?? [];
  }

  return {
    profile: {
      diet: userProfile.diet,
      allergens: userProfile.allergens,
      defaultBudgetPaise: userProfile.default_budget_paise,
      city: userProfile.address.city,
      version: userProfile.version
    },
    address: {
      city: userProfile.address.city,
      lat: userProfile.address.lat,
      lng: userProfile.address.lng,
      version: userProfile.address.version
    },
    addressId: userProfile.address.id,
    addressLabel: userProfile.address.label,
    addressLine: userProfile.address.address_line,
    preferredCuisines
  };
}

export interface SearchRestaurantsParams {
  query?: string;
  restaurant_name?: string;
  cuisine?: Cuisine;
  diet?: Diet;
  exclude_allergens?: string[];
  city?: City;
  max_price?: number;
  max_total?: number;
  max_total_exclusive?: boolean;
  quantity?: number;
  min_rating?: number;
  min_dish_rating?: number;
  max_eta_minutes?: number;
  min_spice?: number;
  max_spice?: number;
  limit?: number;
  cursor?: string;
}

export interface SearchRestaurantsResult {
  restaurants: RestaurantSummary[];
  total: number;
  count: number;
  has_more: boolean;
  next_cursor: string | null;
  match_mode: "exact" | "fuzzy" | "filter";
  applied_filters: Record<string, unknown>;
}

/**
 * Structured catalog search enforcing profile diet/allergens/city/open status.
 * SECURITY: explicitly selects allowlisted columns — NEVER selects raw_description_restricted.
 */
export async function searchRestaurants(
  db: TwiggyDb,
  userId: string,
  params: SearchRestaurantsParams,
  speedKph: number
): Promise<SearchRestaurantsResult> {
  const ctx = await loadPolicyContext(db, userId);
  if (params.city && params.city !== ctx.address.city) {
    throw new TwiggyError({
      code: "CITY_MISMATCH",
      message: `Requested city '${params.city}' does not match your delivery city '${ctx.address.city}'.`,
      details: { requested_city: params.city, profile_city: ctx.address.city }
    });
  }

  const extraAllergens = parseOptionalAllergens(params.exclude_allergens);
  const quantity = params.quantity ?? 1;
  const maxPricePaise =
    params.max_price !== undefined ? positiveRupeesToPaise(params.max_price) : undefined;
  const maxTotalPaise =
    params.max_total !== undefined ? positiveRupeesToPaise(params.max_total) : undefined;
  const limit = Math.min(25, Math.max(1, params.limit ?? 5));
  const offset = decodeCursor(params.cursor);

  const requestConstraints: Partial<RequestConstraints> = {
    diet: params.diet,
    exclude_allergens: extraAllergens,
    max_total_paise: maxTotalPaise,
    max_total_exclusive: Boolean(params.max_total_exclusive),
    max_eta_minutes: params.max_eta_minutes,
    min_spice: params.min_spice,
    max_spice: params.max_spice
  };

  // Explicit allowlisted column projection — rawDescriptionRestricted is never queried
  const allCityRestaurants = await db
    .select({
      id: restaurants.id,
      name: restaurants.name,
      normalizedName: restaurants.normalizedName,
      city: restaurants.city,
      cuisine: restaurants.cuisine,
      safeDescription: restaurants.safeDescription,
      lat: restaurants.lat,
      lng: restaurants.lng,
      rating: restaurants.rating,
      openHours: restaurants.openHours,
      isOpen: restaurants.isOpen,
      priceBand: restaurants.priceBand
    })
    .from(restaurants)
    .where(eq(restaurants.city, ctx.address.city));

  let restPool = allCityRestaurants.filter((r) => r.isOpen);
  if (params.cuisine) restPool = restPool.filter((r) => r.cuisine === params.cuisine);
  if (params.min_rating !== undefined)
    restPool = restPool.filter((r) => r.rating >= params.min_rating!);

  let matchMode: "exact" | "fuzzy" | "filter" = "filter";
  if (params.restaurant_name && params.restaurant_name.trim().length > 0) {
    const qNorm = normalizeTextForMatch(params.restaurant_name);
    const exactMatches = restPool.filter(
      (r) => r.normalizedName === qNorm || r.normalizedName.includes(qNorm)
    );
    if (exactMatches.length > 0) {
      restPool = exactMatches;
      matchMode = "exact";
    } else {
      // Labeled fuzzy fallback — never silently pretend it was an exact match
      const fuzzy = restPool
        .map((r) => ({ r, ov: tokenOverlapScore(params.restaurant_name!, r.name) }))
        .filter((x) => x.ov >= 0.4)
        .sort((a, b) => b.ov - a.ov || b.r.rating - a.r.rating)
        .map((x) => x.r);
      restPool = fuzzy;
      matchMode = "fuzzy";
    }
  }

  if (restPool.length === 0) {
    return {
      restaurants: [],
      total: 0,
      count: 0,
      has_more: false,
      next_cursor: null,
      match_mode: matchMode,
      applied_filters: {
        city: ctx.address.city,
        diet: params.diet ?? ctx.profile.diet,
        exclude_allergens: [...new Set([...ctx.profile.allergens, ...extraAllergens])].sort(),
        max_total_paise: maxTotalPaise ?? ctx.profile.defaultBudgetPaise,
        max_total_exclusive: Boolean(params.max_total_exclusive),
        max_eta_minutes: params.max_eta_minutes ?? null,
        min_spice: params.min_spice ?? null,
        max_spice: params.max_spice ?? null,
        cuisine: params.cuisine ?? null,
        restaurant_name: params.restaurant_name ?? null,
        query: params.query ?? null
      }
    };
  }

  const restIds = restPool.map((r) => r.id);
  const dishRows = await db
    .select({
      id: dishes.id,
      restaurantId: dishes.restaurantId,
      name: dishes.name,
      normalizedName: dishes.normalizedName,
      vegType: dishes.vegType,
      jainFriendly: dishes.jainFriendly,
      spiceLevel: dishes.spiceLevel,
      allergens: dishes.allergens,
      pricePaise: dishes.pricePaise,
      prepMinutes: dishes.prepMinutes,
      rating: dishes.rating
    })
    .from(dishes)
    .where(inArray(dishes.restaurantId, restIds));

  const dishesByRest = new Map<string, typeof dishRows>();
  for (const d of dishRows) {
    const bucket = dishesByRest.get(d.restaurantId) ?? [];
    bucket.push(d);
    dishesByRest.set(d.restaurantId, bucket);
  }

  const qNorm = params.query ? normalizeTextForMatch(params.query) : "";
  const qTokens = qNorm ? qNorm.split(" ").filter((t) => t.length >= 2) : [];

  const matchedSummaries: Array<{ summary: RestaurantSummary; bestScore: number }> = [];

  for (const r of restPool) {
    const rDishes = dishesByRest.get(r.id) ?? [];
    const eligibleMatches: Array<{ dish: MatchedDish; score: number }> = [];

    for (const d of rDishes) {
      if (params.min_dish_rating !== undefined && d.rating < params.min_dish_rating) continue;
      if (maxPricePaise !== undefined && d.pricePaise > maxPricePaise) continue;
      if (qTokens.length > 0) {
        // Require exact substring or all meaningful query tokens present in dish name
        const hasSub = d.normalizedName.includes(qNorm);
        const allTokens = qTokens.every((t) => d.normalizedName.includes(t));
        if (!hasSub && !allTokens) continue;
      }

      const dishPolicy = {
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
      };
      const restPolicy = {
        id: r.id,
        name: r.name,
        city: r.city as City,
        cuisine: r.cuisine as Cuisine,
        lat: r.lat,
        lng: r.lng,
        openHours: r.openHours,
        isOpen: r.isOpen
      };

      const decision = validateDish(
        dishPolicy,
        restPolicy,
        ctx.profile,
        ctx.address,
        requestConstraints,
        quantity,
        speedKph
      );
      if (!decision.allowed) continue;

      const eta = estimateDishETA(d.prepMinutes, restPolicy, ctx.address, speedKph);
      const { score, reasons } = scoreCandidate(
        {
          dishId: d.id,
          dishRating: d.rating,
          restaurantRating: r.rating,
          pricePaise: d.pricePaise * quantity,
          etaMinutes: eta.etaMinutes,
          spiceLevel: d.spiceLevel,
          vegType: d.vegType,
          cuisine: r.cuisine
        },
        {
          budgetPaise: decision.effectiveBudgetPaise,
          maxEtaMinutes: decision.effectiveMaxEtaMinutes,
          minSpice: params.min_spice ?? null,
          maxSpice: params.max_spice ?? null,
          preferredCuisines: ctx.preferredCuisines,
          query: params.query
        },
        d.name
      );

      eligibleMatches.push({
        score,
        dish: {
          dish_id: d.id,
          name: d.name,
          veg_type: d.vegType as VegType,
          jain_friendly: d.jainFriendly,
          spice_level: d.spiceLevel,
          allergens: d.allergens as Allergen[],
          price: Number((d.pricePaise / 100).toFixed(2)),
          price_paise: d.pricePaise,
          prep_minutes: d.prepMinutes,
          eta_minutes: eta.etaMinutes,
          rating: d.rating,
          eligible: true,
          blocked_reasons: [],
          score,
          match_reasons: reasons
        }
      });
    }

    if (eligibleMatches.length === 0) continue;

    eligibleMatches.sort(
      (a, b) => b.score - a.score || a.dish.dish_id.localeCompare(b.dish.dish_id)
    );
    const topDishes = eligibleMatches.slice(0, 3).map((x) => x.dish);
    const bestDish = topDishes[0]!;
    const minPricePaise = Math.min(...eligibleMatches.map((x) => x.dish.price_paise));
    const minEta = Math.min(...eligibleMatches.map((x) => x.dish.eta_minutes));
    const etaRef = estimateDishETA(
      bestDish.prep_minutes,
      { lat: r.lat, lng: r.lng },
      ctx.address,
      speedKph
    );

    matchedSummaries.push({
      bestScore: eligibleMatches[0]!.score,
      summary: {
        restaurant_id: r.id,
        name: r.name,
        city: r.city as City,
        cuisine: r.cuisine as Cuisine,
        safe_description: r.safeDescription,
        rating: r.rating,
        price_band: r.priceBand,
        open_hours: r.openHours,
        is_open: r.isOpen,
        distance_km: etaRef.distanceKm,
        travel_minutes: etaRef.travelMinutes,
        eta_minutes: minEta,
        min_price: Number((minPricePaise / 100).toFixed(2)),
        min_price_paise: minPricePaise,
        matched_dishes: topDishes,
        match_type: matchMode
      }
    });
  }

  matchedSummaries.sort(
    (a, b) =>
      b.bestScore - a.bestScore ||
      b.summary.rating - a.summary.rating ||
      a.summary.restaurant_id.localeCompare(b.summary.restaurant_id)
  );

  const total = matchedSummaries.length;
  const page = matchedSummaries.slice(offset, offset + limit).map((x) => x.summary);
  const nextOffset = offset + page.length;
  const hasMore = nextOffset < total;

  return {
    restaurants: page,
    total,
    count: page.length,
    has_more: hasMore,
    next_cursor: hasMore ? encodeCursor(nextOffset) : null,
    match_mode: matchMode,
    applied_filters: {
      city: ctx.address.city,
      diet: params.diet ?? ctx.profile.diet,
      exclude_allergens: [...new Set([...ctx.profile.allergens, ...extraAllergens])].sort(),
      max_total_paise: maxTotalPaise ?? ctx.profile.defaultBudgetPaise,
      max_total_exclusive: Boolean(params.max_total_exclusive),
      max_eta_minutes: params.max_eta_minutes ?? null,
      min_spice: params.min_spice ?? null,
      max_spice: params.max_spice ?? null,
      cuisine: params.cuisine ?? null,
      restaurant_name: params.restaurant_name ?? null,
      query: params.query ?? null
    }
  };
}

export interface GetMenuParams {
  restaurant_id: string;
  query?: string;
  diet?: Diet;
  exclude_allergens?: string[];
  max_price?: number;
  max_eta_minutes?: number;
  min_spice?: number;
  max_spice?: number;
  include_ineligible?: boolean;
  limit?: number;
  cursor?: string;
}

export async function getRestaurantMenu(
  db: TwiggyDb,
  userId: string,
  params: GetMenuParams,
  speedKph: number
) {
  const ctx = await loadPolicyContext(db, userId);
  const extraAllergens = parseOptionalAllergens(params.exclude_allergens);
  const includeIneligible = params.include_ineligible ?? true;
  const maxPricePaise =
    params.max_price !== undefined ? positiveRupeesToPaise(params.max_price) : undefined;
  const limit = Math.min(50, Math.max(1, params.limit ?? 25));
  const offset = decodeCursor(params.cursor);

  // Explicit allowlisted column projection — NEVER rawDescriptionRestricted
  const [rest] = await db
    .select({
      id: restaurants.id,
      name: restaurants.name,
      city: restaurants.city,
      cuisine: restaurants.cuisine,
      safeDescription: restaurants.safeDescription,
      lat: restaurants.lat,
      lng: restaurants.lng,
      rating: restaurants.rating,
      openHours: restaurants.openHours,
      isOpen: restaurants.isOpen,
      priceBand: restaurants.priceBand,
      catalogVersion: restaurants.catalogVersion
    })
    .from(restaurants)
    .where(eq(restaurants.id, params.restaurant_id))
    .limit(1);

  if (!rest) {
    throw new TwiggyError({
      code: "NOT_FOUND",
      message: `Restaurant '${params.restaurant_id}' does not exist.`
    });
  }

  const allDishes = await db
    .select({
      id: dishes.id,
      restaurantId: dishes.restaurantId,
      name: dishes.name,
      normalizedName: dishes.normalizedName,
      vegType: dishes.vegType,
      jainFriendly: dishes.jainFriendly,
      spiceLevel: dishes.spiceLevel,
      allergens: dishes.allergens,
      pricePaise: dishes.pricePaise,
      prepMinutes: dishes.prepMinutes,
      rating: dishes.rating
    })
    .from(dishes)
    .where(eq(dishes.restaurantId, rest.id));

  const requestConstraints: Partial<RequestConstraints> = {
    diet: params.diet,
    exclude_allergens: extraAllergens,
    max_eta_minutes: params.max_eta_minutes,
    min_spice: params.min_spice,
    max_spice: params.max_spice
  };

  const qNorm = params.query ? normalizeTextForMatch(params.query) : "";
  const restPolicy = {
    id: rest.id,
    name: rest.name,
    city: rest.city as City,
    cuisine: rest.cuisine as Cuisine,
    lat: rest.lat,
    lng: rest.lng,
    openHours: rest.openHours,
    isOpen: rest.isOpen
  };

  const evaluated: MatchedDish[] = [];
  for (const d of allDishes.sort((a, b) => a.id.localeCompare(b.id))) {
    if (qNorm && !d.normalizedName.includes(qNorm)) continue;
    if (maxPricePaise !== undefined && d.pricePaise > maxPricePaise) continue;
    const dishPolicy = {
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
    };
    const decision = validateDish(
      dishPolicy,
      restPolicy,
      ctx.profile,
      ctx.address,
      requestConstraints,
      1,
      speedKph
    );
    const eta = estimateDishETA(d.prepMinutes, restPolicy, ctx.address, speedKph);
    if (!decision.allowed && !includeIneligible) continue;
    evaluated.push({
      dish_id: d.id,
      name: d.name,
      veg_type: d.vegType as VegType,
      jain_friendly: d.jainFriendly,
      spice_level: d.spiceLevel,
      allergens: d.allergens as Allergen[],
      price: Number((d.pricePaise / 100).toFixed(2)),
      price_paise: d.pricePaise,
      prep_minutes: d.prepMinutes,
      eta_minutes: eta.etaMinutes,
      rating: d.rating,
      eligible: decision.allowed,
      blocked_reasons: decision.violations.map((v) => `${v.code}: ${v.message}`)
    });
  }

  const total = evaluated.length;
  const page = evaluated.slice(offset, offset + limit);
  const nextOffset = offset + page.length;
  const hasMore = nextOffset < total;

  return {
    restaurant: {
      restaurant_id: rest.id,
      name: rest.name,
      city: rest.city as City,
      cuisine: rest.cuisine as Cuisine,
      safe_description: rest.safeDescription,
      rating: rest.rating,
      price_band: rest.priceBand,
      open_hours: rest.openHours,
      is_open: rest.isOpen,
      catalog_version: rest.catalogVersion
    },
    dishes: page,
    total,
    count: page.length,
    has_more: hasMore,
    next_cursor: hasMore ? encodeCursor(nextOffset) : null
  };
}

export async function getRestaurantMealPlans(
  db: TwiggyDb,
  userId: string,
  restaurantId: string,
  speedKph: number,
  maxTotalRupees?: number,
  maxEtaMinutes?: number
): Promise<{ restaurant_id: string; plans: MealPlanOption[] }> {
  const ctx = await loadPolicyContext(db, userId);
  const menu = await getRestaurantMenu(
    db,
    userId,
    {
      restaurant_id: restaurantId,
      include_ineligible: false,
      max_eta_minutes: maxEtaMinutes,
      limit: 50
    },
    speedKph
  );
  const cap = maxTotalRupees
    ? Math.min(positiveRupeesToPaise(maxTotalRupees), ctx.profile.defaultBudgetPaise)
    : ctx.profile.defaultBudgetPaise;
  return {
    restaurant_id: restaurantId,
    plans: buildMealPlans(menu.dishes, cap, maxEtaMinutes ?? null, 2)
  };
}

/**
 * Helper for safe-alternative discovery when a requested restaurant name is missing or ambiguous.
 * Returns exact and fuzzy restaurant matches (open or closed flagged clearly) without silently mapping.
 */
export async function lookupRestaurantsByName(db: TwiggyDb, city: City, nameQuery: string) {
  const norm = normalizeTextForMatch(nameQuery);
  const rows = await db
    .select({
      id: restaurants.id,
      name: restaurants.name,
      normalizedName: restaurants.normalizedName,
      city: restaurants.city,
      cuisine: restaurants.cuisine,
      safeDescription: restaurants.safeDescription,
      rating: restaurants.rating,
      isOpen: restaurants.isOpen,
      openHours: restaurants.openHours
    })
    .from(restaurants)
    .where(eq(restaurants.city, city));

  const exact = rows.filter((r) => r.normalizedName === norm);
  if (exact.length > 0) return { exact, partial: [] as typeof rows, fuzzy: [] as typeof rows };

  const partial = rows.filter((r) => r.normalizedName.includes(norm));
  if (partial.length > 0) return { exact: [], partial, fuzzy: [] as typeof rows };

  // Check numeric suffix or token overlap (e.g., "Spice House 7" vs "Dosa Junction 7" — labeled explicitly as fuzzy!)
  const fuzzy = rows
    .map((r) => ({ r, score: tokenOverlapScore(nameQuery, r.name) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || b.r.rating - a.r.rating)
    .slice(0, 3)
    .map((x) => x.r);

  return { exact: [], partial: [], fuzzy };
}
