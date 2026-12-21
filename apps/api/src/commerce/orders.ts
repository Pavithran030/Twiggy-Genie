import { and, asc, desc, eq, max } from "drizzle-orm";
import {
  CANCELLABLE_ORDER_STATUSES,
  type Allergen,
  type City,
  type OrderStatus,
  type OrderView,
  type VegType
} from "@twiggy/contracts";
import { orderEvents, orderItems, orders, userPreferences, type TwiggyDb } from "@twiggy/db";
import { paiseToRupees } from "@twiggy/domain";
import { TwiggyError } from "../safety/errors.js";

export function formatOrderView(
  order: typeof orders.$inferSelect,
  items: Array<typeof orderItems.$inferSelect>,
  events: Array<typeof orderEvents.$inferSelect>
): OrderView {
  const status = order.status as OrderStatus;
  const estDelivery = new Date(order.createdAt.getTime() + order.etaMinutes * 60_000);
  return {
    order_id: order.id,
    restaurant_id: order.restaurantId,
    restaurant_name: order.restaurantName,
    status,
    current_status: status,
    items: items.map((i) => ({
      dish_id: i.dishId,
      name: i.name,
      veg_type: i.vegType as VegType,
      jain_friendly: i.jainFriendly,
      allergens: i.allergens as Allergen[],
      quantity: i.quantity,
      unit_price_paise: i.unitPricePaise,
      line_total_paise: i.lineTotalPaise,
      unit_price: paiseToRupees(i.unitPricePaise),
      line_total: paiseToRupees(i.lineTotalPaise)
    })),
    subtotal_paise: order.subtotalPaise,
    delivery_fee_paise: order.deliveryFeePaise,
    taxes_paise: order.taxesPaise,
    total_paise: order.totalPaise,
    total: paiseToRupees(order.totalPaise),
    eta_minutes: order.etaMinutes,
    distance_km: order.distanceKm,
    delivery_city: order.deliveryCity as City,
    delivery_address_label: order.deliveryAddressLabel,
    delivery_address_line: order.deliveryAddressLine,
    can_cancel: CANCELLABLE_ORDER_STATUSES.includes(status),
    created_at: order.createdAt.toISOString(),
    ordered_at: order.createdAt.toISOString(),
    cancelled_at: order.cancelledAt?.toISOString() ?? null,
    cancel_reason: order.cancelReason ?? null,
    estimated_delivery_at: estDelivery.toISOString(),
    status_timeline: events
      .sort((a, b) => a.sequence - b.sequence)
      .map((e) => ({
        sequence: e.sequence,
        status: e.status as OrderStatus,
        planned_at: e.plannedAt.toISOString(),
        occurred_at: e.occurredAt.toISOString(),
        note: e.note
      })),
    simulated: true
  };
}

export async function getOrder(db: TwiggyDb, userId: string, orderId: string): Promise<OrderView> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orderId)) {
    throw new TwiggyError({ code: "NOT_FOUND", message: "Order not found." });
  }
  const [order] = await db
    .select()
    .from(orders)
    .where(and(eq(orders.id, orderId), eq(orders.userId, userId)))
    .limit(1);
  if (!order) {
    throw new TwiggyError({ code: "NOT_FOUND", message: "Order not found." });
  }
  const items = await db
    .select()
    .from(orderItems)
    .where(eq(orderItems.orderId, order.id))
    .orderBy(asc(orderItems.dishId));
  const events = await db
    .select()
    .from(orderEvents)
    .where(eq(orderEvents.orderId, order.id))
    .orderBy(asc(orderEvents.sequence));
  return formatOrderView(order, items, events);
}

export async function listOrders(
  db: TwiggyDb,
  userId: string,
  limit: number = 25
): Promise<OrderView[]> {
  const rows = await db
    .select()
    .from(orders)
    .where(eq(orders.userId, userId))
    .orderBy(desc(orders.createdAt))
    .limit(Math.min(50, Math.max(1, limit)));
  const out: OrderView[] = [];
  for (const order of rows) {
    const items = await db
      .select()
      .from(orderItems)
      .where(eq(orderItems.orderId, order.id))
      .orderBy(asc(orderItems.dishId));
    const events = await db
      .select()
      .from(orderEvents)
      .where(eq(orderEvents.orderId, order.id))
      .orderBy(asc(orderEvents.sequence));
    out.push(formatOrderView(order, items, events));
  }
  return out;
}

export async function cancelOrder(
  db: TwiggyDb,
  userId: string,
  orderId: string,
  reason?: string,
  clockNow: () => Date = () => new Date()
): Promise<OrderView> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orderId)) {
    throw new TwiggyError({ code: "NOT_FOUND", message: "Order not found." });
  }
  const now = clockNow();

  return db.transaction(async (tx) => {
    const [order] = await tx
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.userId, userId)))
      .for("update");
    if (!order) {
      throw new TwiggyError({ code: "NOT_FOUND", message: "Order not found." });
    }

    const currentStatus = order.status as OrderStatus;
    if (!CANCELLABLE_ORDER_STATUSES.includes(currentStatus)) {
      throw new TwiggyError({
        code: "CANCELLATION_NOT_ALLOWED",
        message: `Order cannot be cancelled once it is '${currentStatus}'. Cancellation is permitted only in PLACED or ACCEPTED states.`,
        details: { current_status: currentStatus }
      });
    }

    const [seqRow] = await tx
      .select({ maxSeq: max(orderEvents.sequence) })
      .from(orderEvents)
      .where(eq(orderEvents.orderId, order.id));
    const nextSeq = (seqRow?.maxSeq ?? 1) + 1;

    const cleanReason = reason?.trim() || "Cancelled by customer";
    const [updated] = await tx
      .update(orders)
      .set({
        status: "CANCELLED",
        nextTransitionAt: null,
        cancelledAt: now,
        cancelReason: cleanReason,
        updatedAt: now
      })
      .where(eq(orders.id, order.id))
      .returning();

    await tx.insert(orderEvents).values({
      orderId: order.id,
      sequence: nextSeq,
      status: "CANCELLED",
      plannedAt: now,
      occurredAt: now,
      note: cleanReason
    });

    const items = await tx
      .select()
      .from(orderItems)
      .where(eq(orderItems.orderId, order.id))
      .orderBy(asc(orderItems.dishId));
    const events = await tx
      .select()
      .from(orderEvents)
      .where(eq(orderEvents.orderId, order.id))
      .orderBy(asc(orderEvents.sequence));

    return formatOrderView(updated ?? order, items, events);
  });
}

export async function getUserPreferences(db: TwiggyDb, userId: string) {
  const [pref] = await db
    .select()
    .from(userPreferences)
    .where(eq(userPreferences.userId, userId))
    .limit(1);
  return pref
    ? {
        favorite_cuisines: pref.favoriteCuisines,
        favorite_restaurant_ids: pref.favoriteRestaurantIds,
        typical_budget_paise: pref.typicalBudgetPaise,
        order_count: pref.orderCount,
        updated_at: pref.updatedAt.toISOString()
      }
    : {
        favorite_cuisines: [] as string[],
        favorite_restaurant_ids: [] as string[],
        typical_budget_paise: null as number | null,
        order_count: 0,
        updated_at: null as string | null
      };
}

export async function clearUserPreferences(db: TwiggyDb, userId: string): Promise<void> {
  await db.delete(userPreferences).where(eq(userPreferences.userId, userId));
}
