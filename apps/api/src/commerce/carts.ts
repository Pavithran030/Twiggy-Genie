import { and, asc, eq, gt, isNull } from "drizzle-orm";
import type {
  Allergen,
  ApprovalStage,
  CartItemView,
  CartView,
  City,
  Cuisine,
  Diet,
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
  profiles,
  restaurants,
  type TwiggyDb
} from "@twiggy/db";
import {
  calculateCartTotals,
  estimateCartETA,
  mergeTighterConstraints,
  normalizeAllergens,
  paiseToRupees,
  positiveRupeesToPaise,
  resolveEffectiveConstraints,
  validateCart
} from "@twiggy/domain";
import { canonicalJsonHash } from "../safety/crypto.js";
import { TwiggyError } from "../safety/errors.js";

function parseRequestConstraintsFromArgs(args: {
  diet?: Diet;
  exclude_allergens?: string[];
  max_total?: number;
  max_total_exclusive?: boolean;
  max_eta_minutes?: number;
}): Partial<RequestConstraints> {
  const out: Partial<RequestConstraints> = {};
  if (args.diet) out.diet = args.diet;
  if (args.exclude_allergens && args.exclude_allergens.length > 0) {
    const norm = normalizeAllergens(args.exclude_allergens);
    if (!norm.ok) {
      throw new TwiggyError({
        code: "UNSUPPORTED_ALLERGEN",
        message: `Unsupported allergen(s): ${norm.unsupported.join(", ")}`,
        details: { unsupported: norm.unsupported }
      });
    }
    out.exclude_allergens = norm.allergens;
  }
  if (args.max_total !== undefined) {
    out.max_total_paise = positiveRupeesToPaise(args.max_total);
    out.max_total_exclusive = Boolean(args.max_total_exclusive);
  }
  if (args.max_eta_minutes !== undefined) {
    out.max_eta_minutes = args.max_eta_minutes;
  }
  return out;
}

function normalizeStoredConstraints(raw: unknown): RequestConstraints {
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

export async function ensureActiveCart(
  tx: Parameters<Parameters<TwiggyDb["transaction"]>[0]>[0] | TwiggyDb,
  userId: string
) {
  const existing = await tx
    .select()
    .from(carts)
    .where(and(eq(carts.userId, userId), eq(carts.status, "ACTIVE")))
    .limit(1);
  if (existing[0]) return existing[0];

  const [defaultAddr] = await tx
    .select({ id: addresses.id })
    .from(addresses)
    .where(and(eq(addresses.userId, userId), eq(addresses.isDefault, true)))
    .limit(1);

  try {
    const [inserted] = await tx
      .insert(carts)
      .values({
        userId,
        addressId: defaultAddr?.id ?? null,
        version: 0,
        status: "ACTIVE",
        constraintSnapshot: {}
      })
      .returning();
    if (inserted) return inserted;
  } catch (err: unknown) {
    const pgErr = err as { code?: string; cause?: { code?: string } };
    if (pgErr.code !== "23505" && pgErr.cause?.code !== "23505") throw err;
  }

  const [retry] = await tx
    .select()
    .from(carts)
    .where(and(eq(carts.userId, userId), eq(carts.status, "ACTIVE")))
    .limit(1);
  if (!retry) throw new Error("Could not acquire active cart");
  return retry;
}

export async function getCartView(
  dbOrTx: Parameters<Parameters<TwiggyDb["transaction"]>[0]>[0] | TwiggyDb,
  userId: string,
  speedKph: number,
  now = new Date()
): Promise<CartView> {
  const cart = await ensureActiveCart(dbOrTx, userId);

  const [profile] = await dbOrTx
    .select()
    .from(profiles)
    .where(eq(profiles.userId, userId))
    .limit(1);
  if (!profile) {
    throw new TwiggyError({ code: "NOT_FOUND", message: "Profile not found." });
  }

  const [addr] = await dbOrTx
    .select()
    .from(addresses)
    .where(and(eq(addresses.userId, userId), eq(addresses.isDefault, true)))
    .limit(1);
  if (!addr) {
    throw new TwiggyError({ code: "NOT_FOUND", message: "Default address not found." });
  }

  const lineRows = await dbOrTx
    .select({
      quantity: cartItems.quantity,
      dishId: dishes.id,
      restaurantId: dishes.restaurantId,
      name: dishes.name,
      vegType: dishes.vegType,
      jainFriendly: dishes.jainFriendly,
      spiceLevel: dishes.spiceLevel,
      allergens: dishes.allergens,
      pricePaise: dishes.pricePaise,
      prepMinutes: dishes.prepMinutes,
      rating: dishes.rating
    })
    .from(cartItems)
    .innerJoin(dishes, eq(dishes.id, cartItems.dishId))
    .where(eq(cartItems.cartId, cart.id))
    .orderBy(asc(dishes.id));

  let rest: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    lat: number;
    lng: number;
    openHours: string;
    isOpen: boolean;
  } | null = null;

  const restId = cart.restaurantId ?? lineRows[0]?.restaurantId ?? null;
  if (restId) {
    const [r] = await dbOrTx
      .select({
        id: restaurants.id,
        name: restaurants.name,
        city: restaurants.city,
        cuisine: restaurants.cuisine,
        lat: restaurants.lat,
        lng: restaurants.lng,
        openHours: restaurants.openHours,
        isOpen: restaurants.isOpen
      })
      .from(restaurants)
      .where(eq(restaurants.id, restId))
      .limit(1);
    rest = r ?? null;
  }

  const storedConstraints = normalizeStoredConstraints(cart.constraintSnapshot);
  const profilePolicy = {
    diet: profile.diet as Diet,
    allergens: profile.allergens,
    defaultBudgetPaise: profile.defaultBudgetPaise,
    city: addr.city as City,
    version: profile.version
  };
  const addrPolicy = {
    city: addr.city as City,
    lat: addr.lat,
    lng: addr.lng,
    version: addr.version
  };
  const restPolicy = rest
    ? {
        id: rest.id,
        name: rest.name,
        city: rest.city as City,
        cuisine: rest.cuisine as Cuisine,
        lat: rest.lat,
        lng: rest.lng,
        openHours: rest.openHours,
        isOpen: rest.isOpen
      }
    : null;

  const policyLines = lineRows.map((l) => ({
    quantity: l.quantity,
    dish: {
      id: l.dishId,
      restaurantId: l.restaurantId,
      name: l.name,
      vegType: l.vegType as VegType,
      jainFriendly: l.jainFriendly,
      spiceLevel: l.spiceLevel,
      allergens: l.allergens,
      pricePaise: l.pricePaise,
      prepMinutes: l.prepMinutes,
      rating: l.rating
    }
  }));

  const totals = calculateCartTotals(
    policyLines.map((l) => ({ unitPricePaise: l.dish.pricePaise, quantity: l.quantity }))
  );
  const eta = restPolicy
    ? estimateCartETA(
        policyLines.map((l) => l.dish.prepMinutes),
        restPolicy,
        addrPolicy,
        speedKph
      )
    : { distanceKmExact: 0, distanceKm: 0, prepMinutes: 0, travelMinutes: 0, etaMinutes: 0 };

  const decision = validateCart(
    policyLines,
    restPolicy,
    profilePolicy,
    addrPolicy,
    storedConstraints,
    speedKph
  );
  const resolved = resolveEffectiveConstraints(profilePolicy, storedConstraints);

  const items: CartItemView[] = lineRows.map((l) => ({
    dish_id: l.dishId,
    restaurant_id: l.restaurantId,
    name: l.name,
    veg_type: l.vegType as VegType,
    jain_friendly: l.jainFriendly,
    spice_level: l.spiceLevel,
    allergens: l.allergens as Allergen[],
    quantity: l.quantity,
    unit_price_paise: l.pricePaise,
    unit_price: paiseToRupees(l.pricePaise),
    line_total_paise: l.pricePaise * l.quantity,
    line_total: paiseToRupees(l.pricePaise * l.quantity),
    prep_minutes: l.prepMinutes,
    rating: l.rating
  }));

  const [pending] = await dbOrTx
    .select()
    .from(checkoutPreviews)
    .where(
      and(
        eq(checkoutPreviews.cartId, cart.id),
        eq(checkoutPreviews.userId, userId),
        eq(checkoutPreviews.cartVersion, cart.version),
        isNull(checkoutPreviews.usedAt),
        isNull(checkoutPreviews.invalidatedAt),
        gt(checkoutPreviews.expiresAt, now)
      )
    )
    .limit(1);

  return {
    cart_id: cart.id,
    version: cart.version,
    status: cart.status as "ACTIVE" | "CHECKED_OUT",
    restaurant_id: rest?.id ?? null,
    restaurant_name: rest?.name ?? null,
    restaurant_is_open: rest ? rest.isOpen : null,
    city: addr.city as City,
    items,
    item_count: items.reduce((sum, i) => sum + i.quantity, 0),
    subtotal_paise: totals.subtotalPaise,
    delivery_fee_paise: totals.deliveryFeePaise,
    taxes_paise: totals.taxesPaise,
    total_paise: totals.totalPaise,
    total: paiseToRupees(totals.totalPaise),
    budget_paise: profile.defaultBudgetPaise,
    budget: paiseToRupees(profile.defaultBudgetPaise),
    effective_budget_paise: resolved.effectiveBudgetPaise,
    remaining_budget_paise: resolved.effectiveBudgetPaise - totals.totalPaise,
    prep_minutes: eta.prepMinutes,
    travel_minutes: eta.travelMinutes,
    distance_km: eta.distanceKm,
    eta_minutes: eta.etaMinutes,
    applied_constraints: storedConstraints,
    violations: items.length === 0 ? [] : decision.violations,
    eligible_for_preview: items.length > 0 && decision.allowed,
    pending_preview: pending
      ? {
          stage: pending.stage as ApprovalStage,
          expires_at: pending.expiresAt.toISOString(),
          cart_version: pending.cartVersion,
          requires_extra_confirmation: pending.stage === "HIGH_SPEND_REVIEW",
          receipt: pending.receiptJson as unknown as SafetyReceipt
        }
      : null
  };
}

export interface AddToCartParams {
  dish_id: string;
  quantity?: number;
  max_total?: number;
  max_total_exclusive?: boolean;
  max_eta_minutes?: number;
  diet?: Diet;
  exclude_allergens?: string[];
  expected_cart_version?: number;
  idempotency_key?: string;
}

export async function addToCart(
  db: TwiggyDb,
  userId: string,
  params: AddToCartParams,
  speedKph: number,
  maxItemQuantity: number = 50
): Promise<CartView> {
  const qty = params.quantity ?? 1;
  if (!Number.isSafeInteger(qty) || qty < 1 || qty > maxItemQuantity) {
    throw new TwiggyError({
      code: "INVALID_ARGUMENT",
      message: `Quantity must be an integer between 1 and ${maxItemQuantity}.`
    });
  }
  const incomingConstraints = parseRequestConstraintsFromArgs(params);
  const requestHash = canonicalJsonHash({ op: "add_to_cart", params });

  return db.transaction(async (tx) => {
    if (params.idempotency_key) {
      const [existingKey] = await tx
        .select()
        .from(idempotencyKeys)
        .where(
          and(
            eq(idempotencyKeys.userId, userId),
            eq(idempotencyKeys.operation, "add_to_cart"),
            eq(idempotencyKeys.key, params.idempotency_key)
          )
        )
        .limit(1);
      if (existingKey) {
        if (existingKey.requestHash !== requestHash) {
          throw new TwiggyError({
            code: "INVALID_ARGUMENT",
            message: "Idempotency key already used with a different request payload."
          });
        }
        return existingKey.responseJson as unknown as CartView;
      }
    }

    // Lock order: profiles -> addresses -> carts -> restaurants -> dishes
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

    const activeCartInit = await ensureActiveCart(tx, userId);
    const [cart] = await tx
      .select()
      .from(carts)
      .where(eq(carts.id, activeCartInit.id))
      .for("update");
    if (!cart) throw new TwiggyError({ code: "NOT_FOUND", message: "Active cart not found." });

    if (
      params.expected_cart_version !== undefined &&
      cart.version !== params.expected_cart_version
    ) {
      throw new TwiggyError({
        code: "STALE_CART",
        message: `Cart version mismatch: expected ${params.expected_cart_version}, current ${cart.version}.`,
        details: { expected_version: params.expected_cart_version, current_version: cart.version }
      });
    }

    const [targetDish] = await tx
      .select()
      .from(dishes)
      .where(eq(dishes.id, params.dish_id))
      .limit(1);
    if (!targetDish) {
      throw new TwiggyError({
        code: "NOT_FOUND",
        message: `Dish '${params.dish_id}' does not exist.`
      });
    }

    const [targetRest] = await tx
      .select({
        id: restaurants.id,
        name: restaurants.name,
        city: restaurants.city,
        cuisine: restaurants.cuisine,
        lat: restaurants.lat,
        lng: restaurants.lng,
        openHours: restaurants.openHours,
        isOpen: restaurants.isOpen
      })
      .from(restaurants)
      .where(eq(restaurants.id, targetDish.restaurantId))
      .limit(1);
    if (!targetRest) {
      throw new TwiggyError({ code: "NOT_FOUND", message: "Restaurant not found." });
    }

    const existingItems = await tx
      .select({
        id: cartItems.id,
        dishId: cartItems.dishId,
        quantity: cartItems.quantity,
        restaurantId: dishes.restaurantId,
        name: dishes.name,
        vegType: dishes.vegType,
        jainFriendly: dishes.jainFriendly,
        spiceLevel: dishes.spiceLevel,
        allergens: dishes.allergens,
        pricePaise: dishes.pricePaise,
        prepMinutes: dishes.prepMinutes,
        rating: dishes.rating
      })
      .from(cartItems)
      .innerJoin(dishes, eq(dishes.id, cartItems.dishId))
      .where(eq(cartItems.cartId, cart.id));

    if (existingItems.length > 0 && cart.restaurantId && cart.restaurantId !== targetRest.id) {
      throw new TwiggyError({
        code: "CART_RESTAURANT_CONFLICT",
        message: `Your cart already contains items from restaurant ${cart.restaurantId}. Clear the cart before ordering from ${targetRest.name} (${targetRest.id}).`,
        details: {
          current_restaurant_id: cart.restaurantId,
          requested_restaurant_id: targetRest.id
        },
        suggestedAction:
          "Call update_cart with action='CLEAR' first if you want to switch restaurants."
      });
    }

    const mergedConstraints = mergeTighterConstraints(
      normalizeStoredConstraints(cart.constraintSnapshot),
      incomingConstraints,
      "user_request"
    );

    const existingForDish = existingItems.find((i) => i.dishId === targetDish.id);
    const nextQty = (existingForDish?.quantity ?? 0) + qty;
    if (nextQty > maxItemQuantity) {
      throw new TwiggyError({
        code: "INVALID_ARGUMENT",
        message: `Total quantity for ${targetDish.name} (${nextQty}) exceeds limit of ${maxItemQuantity}.`,
        details: { actual: nextQty, limit: maxItemQuantity }
      });
    }

    // Build simulated resulting cart and validate EVERY line & total against policy
    const simulatedLines = existingItems
      .filter((i) => i.dishId !== targetDish.id)
      .map((i) => ({
        quantity: i.quantity,
        dish: {
          id: i.dishId,
          restaurantId: i.restaurantId,
          name: i.name,
          vegType: i.vegType as VegType,
          jainFriendly: i.jainFriendly,
          spiceLevel: i.spiceLevel,
          allergens: i.allergens,
          pricePaise: i.pricePaise,
          prepMinutes: i.prepMinutes,
          rating: i.rating
        }
      }));
    simulatedLines.push({
      quantity: nextQty,
      dish: {
        id: targetDish.id,
        restaurantId: targetDish.restaurantId,
        name: targetDish.name,
        vegType: targetDish.vegType as VegType,
        jainFriendly: targetDish.jainFriendly,
        spiceLevel: targetDish.spiceLevel,
        allergens: targetDish.allergens,
        pricePaise: targetDish.pricePaise,
        prepMinutes: targetDish.prepMinutes,
        rating: targetDish.rating
      }
    });

    const decision = validateCart(
      simulatedLines,
      {
        id: targetRest.id,
        name: targetRest.name,
        city: targetRest.city as City,
        cuisine: targetRest.cuisine as Cuisine,
        lat: targetRest.lat,
        lng: targetRest.lng,
        openHours: targetRest.openHours,
        isOpen: targetRest.isOpen
      },
      {
        diet: profile.diet as Diet,
        allergens: profile.allergens,
        defaultBudgetPaise: profile.defaultBudgetPaise,
        city: addr.city as City,
        version: profile.version
      },
      { city: addr.city as City, lat: addr.lat, lng: addr.lng, version: addr.version },
      mergedConstraints,
      speedKph
    );

    if (!decision.allowed) {
      const primary = decision.violations[0]!;
      throw new TwiggyError({
        code: primary.code,
        message: primary.message,
        details: {
          violations: decision.violations,
          conflicts: primary.conflicts,
          actual: primary.actual,
          limit: primary.limit
        },
        suggestedAction: primary.suggested_action
      });
    }

    if (existingForDish) {
      await tx
        .update(cartItems)
        .set({ quantity: nextQty, updatedAt: new Date() })
        .where(eq(cartItems.id, existingForDish.id));
    } else {
      await tx.insert(cartItems).values({
        cartId: cart.id,
        dishId: targetDish.id,
        quantity: nextQty
      });
    }

    await tx
      .update(carts)
      .set({
        restaurantId: targetRest.id,
        addressId: addr.id,
        constraintSnapshot: mergedConstraints,
        version: cart.version + 1,
        updatedAt: new Date()
      })
      .where(eq(carts.id, cart.id));

    await tx
      .update(checkoutPreviews)
      .set({ invalidatedAt: new Date() })
      .where(
        and(
          eq(checkoutPreviews.cartId, cart.id),
          isNull(checkoutPreviews.usedAt),
          isNull(checkoutPreviews.invalidatedAt)
        )
      );

    const view = await getCartView(tx, userId, speedKph);
    if (params.idempotency_key) {
      await tx.insert(idempotencyKeys).values({
        userId,
        operation: "add_to_cart",
        key: params.idempotency_key,
        requestHash,
        responseJson: view as unknown as Record<string, unknown>
      });
    }
    return view;
  });
}

export interface UpdateCartParams {
  action: "SET_QUANTITY" | "REMOVE" | "SWAP" | "CLEAR";
  dish_id?: string;
  quantity?: number;
  replacement_dish_id?: string;
  max_total?: number;
  max_total_exclusive?: boolean;
  max_eta_minutes?: number;
  expected_cart_version?: number;
  idempotency_key?: string;
}

export async function updateCart(
  db: TwiggyDb,
  userId: string,
  params: UpdateCartParams,
  speedKph: number,
  maxItemQuantity: number = 50
): Promise<CartView> {
  const incomingConstraints = parseRequestConstraintsFromArgs(params);
  const requestHash = canonicalJsonHash({ op: "update_cart", params });

  return db.transaction(async (tx) => {
    if (params.idempotency_key) {
      const [existingKey] = await tx
        .select()
        .from(idempotencyKeys)
        .where(
          and(
            eq(idempotencyKeys.userId, userId),
            eq(idempotencyKeys.operation, "update_cart"),
            eq(idempotencyKeys.key, params.idempotency_key)
          )
        )
        .limit(1);
      if (existingKey) {
        if (existingKey.requestHash !== requestHash) {
          throw new TwiggyError({
            code: "INVALID_ARGUMENT",
            message: "Idempotency key already used with a different request payload."
          });
        }
        return existingKey.responseJson as unknown as CartView;
      }
    }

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

    const activeCartInit = await ensureActiveCart(tx, userId);
    const [cart] = await tx
      .select()
      .from(carts)
      .where(eq(carts.id, activeCartInit.id))
      .for("update");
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

    if (params.action === "CLEAR") {
      await tx.delete(cartItems).where(eq(cartItems.cartId, cart.id));
      await tx
        .update(carts)
        .set({
          restaurantId: null,
          constraintSnapshot: {},
          version: cart.version + 1,
          updatedAt: new Date()
        })
        .where(eq(carts.id, cart.id));
      await tx
        .update(checkoutPreviews)
        .set({ invalidatedAt: new Date() })
        .where(
          and(
            eq(checkoutPreviews.cartId, cart.id),
            isNull(checkoutPreviews.usedAt),
            isNull(checkoutPreviews.invalidatedAt)
          )
        );
      const view = await getCartView(tx, userId, speedKph);
      if (params.idempotency_key) {
        await tx.insert(idempotencyKeys).values({
          userId,
          operation: "update_cart",
          key: params.idempotency_key,
          requestHash,
          responseJson: view as unknown as Record<string, unknown>
        });
      }
      return view;
    }

    if (!params.dish_id) {
      throw new TwiggyError({
        code: "INVALID_ARGUMENT",
        message: `dish_id is required for action '${params.action}'.`
      });
    }

    const currentItems = await tx
      .select({
        id: cartItems.id,
        dishId: cartItems.dishId,
        quantity: cartItems.quantity,
        restaurantId: dishes.restaurantId,
        name: dishes.name,
        vegType: dishes.vegType,
        jainFriendly: dishes.jainFriendly,
        spiceLevel: dishes.spiceLevel,
        allergens: dishes.allergens,
        pricePaise: dishes.pricePaise,
        prepMinutes: dishes.prepMinutes,
        rating: dishes.rating
      })
      .from(cartItems)
      .innerJoin(dishes, eq(dishes.id, cartItems.dishId))
      .where(eq(cartItems.cartId, cart.id));

    const targetLine = currentItems.find((i) => i.dishId === params.dish_id);
    if (!targetLine) {
      throw new TwiggyError({
        code: "NOT_FOUND",
        message: `Dish '${params.dish_id}' is not in your cart.`
      });
    }

    // REMOVE is always allowed even if existing cart became unsafe after a profile edit
    if (params.action === "REMOVE") {
      await tx.delete(cartItems).where(eq(cartItems.id, targetLine.id));
      const remainingCount = currentItems.length - 1;
      await tx
        .update(carts)
        .set({
          restaurantId: remainingCount === 0 ? null : cart.restaurantId,
          constraintSnapshot: remainingCount === 0 ? {} : cart.constraintSnapshot,
          version: cart.version + 1,
          updatedAt: new Date()
        })
        .where(eq(carts.id, cart.id));
      await tx
        .update(checkoutPreviews)
        .set({ invalidatedAt: new Date() })
        .where(
          and(
            eq(checkoutPreviews.cartId, cart.id),
            isNull(checkoutPreviews.usedAt),
            isNull(checkoutPreviews.invalidatedAt)
          )
        );
      const view = await getCartView(tx, userId, speedKph);
      if (params.idempotency_key) {
        await tx.insert(idempotencyKeys).values({
          userId,
          operation: "update_cart",
          key: params.idempotency_key,
          requestHash,
          responseJson: view as unknown as Record<string, unknown>
        });
      }
      return view;
    }

    const mergedConstraints = mergeTighterConstraints(
      normalizeStoredConstraints(cart.constraintSnapshot),
      incomingConstraints,
      "user_request"
    );

    if (params.action === "SET_QUANTITY") {
      const newQty = params.quantity;
      if (!newQty || !Number.isSafeInteger(newQty) || newQty < 1 || newQty > maxItemQuantity) {
        throw new TwiggyError({
          code: "INVALID_ARGUMENT",
          message: `quantity must be an integer between 1 and ${maxItemQuantity}.`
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
          isOpen: restaurants.isOpen
        })
        .from(restaurants)
        .where(eq(restaurants.id, targetLine.restaurantId))
        .limit(1);
      if (!rest) throw new TwiggyError({ code: "NOT_FOUND", message: "Restaurant not found." });

      const simulated = currentItems.map((i) => ({
        quantity: i.dishId === targetLine.dishId ? newQty : i.quantity,
        dish: {
          id: i.dishId,
          restaurantId: i.restaurantId,
          name: i.name,
          vegType: i.vegType as VegType,
          jainFriendly: i.jainFriendly,
          spiceLevel: i.spiceLevel,
          allergens: i.allergens,
          pricePaise: i.pricePaise,
          prepMinutes: i.prepMinutes,
          rating: i.rating
        }
      }));

      const decision = validateCart(
        simulated,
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
        mergedConstraints,
        speedKph
      );

      if (!decision.allowed) {
        const primary = decision.violations[0]!;
        throw new TwiggyError({
          code: primary.code,
          message: primary.message,
          details: {
            violations: decision.violations,
            actual: primary.actual,
            limit: primary.limit
          },
          suggestedAction: primary.suggested_action
        });
      }

      await tx
        .update(cartItems)
        .set({ quantity: newQty, updatedAt: new Date() })
        .where(eq(cartItems.id, targetLine.id));
    } else if (params.action === "SWAP") {
      if (!params.replacement_dish_id) {
        throw new TwiggyError({
          code: "INVALID_ARGUMENT",
          message: "replacement_dish_id is required for SWAP."
        });
      }
      const [replacement] = await tx
        .select()
        .from(dishes)
        .where(eq(dishes.id, params.replacement_dish_id))
        .limit(1);
      if (!replacement) {
        throw new TwiggyError({
          code: "NOT_FOUND",
          message: `Replacement dish '${params.replacement_dish_id}' does not exist.`
        });
      }
      if (currentItems.length > 1 && replacement.restaurantId !== cart.restaurantId) {
        throw new TwiggyError({
          code: "CART_RESTAURANT_CONFLICT",
          message: "Cannot swap to a different restaurant while other items remain in your cart."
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
          isOpen: restaurants.isOpen
        })
        .from(restaurants)
        .where(eq(restaurants.id, replacement.restaurantId))
        .limit(1);
      if (!rest) throw new TwiggyError({ code: "NOT_FOUND", message: "Restaurant not found." });

      const newQty = params.quantity ?? targetLine.quantity;
      if (!Number.isSafeInteger(newQty) || newQty < 1 || newQty > maxItemQuantity) {
        throw new TwiggyError({
          code: "INVALID_ARGUMENT",
          message: `quantity must be between 1 and ${maxItemQuantity}.`
        });
      }

      const existingRepl = currentItems.find(
        (i) => i.dishId === replacement.id && i.dishId !== targetLine.dishId
      );
      const simulated = currentItems
        .filter((i) => i.dishId !== targetLine.dishId && i.dishId !== replacement.id)
        .map((i) => ({
          quantity: i.quantity,
          dish: {
            id: i.dishId,
            restaurantId: i.restaurantId,
            name: i.name,
            vegType: i.vegType as VegType,
            jainFriendly: i.jainFriendly,
            spiceLevel: i.spiceLevel,
            allergens: i.allergens,
            pricePaise: i.pricePaise,
            prepMinutes: i.prepMinutes,
            rating: i.rating
          }
        }));
      simulated.push({
        quantity: (existingRepl?.quantity ?? 0) + newQty,
        dish: {
          id: replacement.id,
          restaurantId: replacement.restaurantId,
          name: replacement.name,
          vegType: replacement.vegType as VegType,
          jainFriendly: replacement.jainFriendly,
          spiceLevel: replacement.spiceLevel,
          allergens: replacement.allergens,
          pricePaise: replacement.pricePaise,
          prepMinutes: replacement.prepMinutes,
          rating: replacement.rating
        }
      });

      const decision = validateCart(
        simulated,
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
        mergedConstraints,
        speedKph
      );

      if (!decision.allowed) {
        const primary = decision.violations[0]!;
        throw new TwiggyError({
          code: primary.code,
          message: primary.message,
          details: {
            violations: decision.violations,
            actual: primary.actual,
            limit: primary.limit
          },
          suggestedAction: primary.suggested_action
        });
      }

      // Atomic swap inside tx: delete old, upsert replacement
      await tx.delete(cartItems).where(eq(cartItems.id, targetLine.id));
      if (existingRepl) {
        await tx
          .update(cartItems)
          .set({ quantity: existingRepl.quantity + newQty, updatedAt: new Date() })
          .where(eq(cartItems.id, existingRepl.id));
      } else {
        await tx.insert(cartItems).values({
          cartId: cart.id,
          dishId: replacement.id,
          quantity: newQty
        });
      }

      await tx
        .update(carts)
        .set({
          restaurantId: rest.id,
          constraintSnapshot: mergedConstraints,
          version: cart.version + 1,
          updatedAt: new Date()
        })
        .where(eq(carts.id, cart.id));
    }

    if (params.action === "SET_QUANTITY") {
      await tx
        .update(carts)
        .set({
          constraintSnapshot: mergedConstraints,
          version: cart.version + 1,
          updatedAt: new Date()
        })
        .where(eq(carts.id, cart.id));
    }

    await tx
      .update(checkoutPreviews)
      .set({ invalidatedAt: new Date() })
      .where(
        and(
          eq(checkoutPreviews.cartId, cart.id),
          isNull(checkoutPreviews.usedAt),
          isNull(checkoutPreviews.invalidatedAt)
        )
      );

    const view = await getCartView(tx, userId, speedKph);
    if (params.idempotency_key) {
      await tx.insert(idempotencyKeys).values({
        userId,
        operation: "update_cart",
        key: params.idempotency_key,
        requestHash,
        responseJson: view as unknown as Record<string, unknown>
      });
    }
    return view;
  });
}
