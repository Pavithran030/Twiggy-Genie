import { EventEmitter } from "node:events";
import { and, asc, eq, inArray, lte, sql } from "drizzle-orm";
import type { OrderStatus, OrderView } from "@twiggy/contracts";
import {
  orderEvents,
  orderItems,
  orders,
  profiles,
  restaurants,
  userPreferences,
  type TwiggyDb
} from "@twiggy/db";
import type { AppLogger } from "../observability/logger.js";
import { formatOrderView } from "./orders.js";

/**
 * Accelerated demo timeline from spec §12:
 *   PLACED (t0) -> ACCEPTED (+10s) -> PREPARING (+20s) -> OUT_FOR_DELIVERY (+45s) -> DELIVERED (+75s)
 */
const TRANSITION_PLAN: Record<
  string,
  { next: OrderStatus; deltaFromPrevMs: number; note: string }
> = {
  PLACED: {
    next: "ACCEPTED",
    deltaFromPrevMs: 10_000,
    note: "Simulated kitchen accepted your order."
  },
  ACCEPTED: {
    next: "PREPARING",
    deltaFromPrevMs: 25_000,
    note: "Simulated kitchen is preparing your dishes."
  },
  PREPARING: {
    next: "OUT_FOR_DELIVERY",
    deltaFromPrevMs: 30_000,
    note: "Simulated courier picked up your order."
  },
  OUT_FOR_DELIVERY: {
    next: "DELIVERED",
    deltaFromPrevMs: 0,
    note: "Simulated order marked delivered."
  }
};

export interface OrderUpdateEvent {
  orderId: string;
  userId: string;
  sequence: number;
  order: OrderView;
}

class OrderEventHub extends EventEmitter {
  publish(evt: OrderUpdateEvent) {
    this.emit(`order:${evt.orderId}`, evt);
    this.emit(`user:${evt.userId}`, evt);
    if (evt.order.status === "PLACED") {
      this.emit("order:active", evt);
    }
  }
}

export const orderEventHub = new OrderEventHub();
orderEventHub.setMaxListeners(200);

async function recomputePreferencesForUser(
  tx: Parameters<Parameters<TwiggyDb["transaction"]>[0]>[0],
  userId: string
): Promise<void> {
  const [prof] = await tx
    .select({ memoryOptIn: profiles.memoryOptIn })
    .from(profiles)
    .where(eq(profiles.userId, userId))
    .limit(1);
  if (!prof?.memoryOptIn) return;

  const delivered = await tx
    .select({
      restaurantId: orders.restaurantId,
      totalPaise: orders.totalPaise,
      cuisine: restaurants.cuisine
    })
    .from(orders)
    .innerJoin(restaurants, eq(restaurants.id, orders.restaurantId))
    .where(and(eq(orders.userId, userId), eq(orders.status, "DELIVERED")));

  if (delivered.length === 0) return;

  const cuisineCounts = new Map<string, number>();
  const restCounts = new Map<string, number>();
  let totalSum = 0;
  for (const d of delivered) {
    cuisineCounts.set(d.cuisine, (cuisineCounts.get(d.cuisine) ?? 0) + 1);
    restCounts.set(d.restaurantId, (restCounts.get(d.restaurantId) ?? 0) + 1);
    totalSum += d.totalPaise;
  }

  const favCuisines = [...cuisineCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([c]) => c);
  const favRestaurants = [...restCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([r]) => r);
  const typicalBudgetPaise = Math.round(totalSum / delivered.length);

  await tx
    .insert(userPreferences)
    .values({
      userId,
      favoriteCuisines: favCuisines,
      favoriteRestaurantIds: favRestaurants,
      typicalBudgetPaise,
      orderCount: delivered.length,
      updatedAt: new Date()
    })
    .onConflictDoUpdate({
      target: userPreferences.userId,
      set: {
        favoriteCuisines: favCuisines,
        favoriteRestaurantIds: favRestaurants,
        typicalBudgetPaise,
        orderCount: delivered.length,
        updatedAt: new Date()
      }
    });
}

/**
 * Durable single tick using PostgreSQL SELECT ... FOR UPDATE SKIP LOCKED.
 * Safe across multiple concurrent worker instances and server restarts.
 */
export async function tickSimulatorOnce(
  db: TwiggyDb,
  now: Date = new Date(),
  maxBatch: number = 25
): Promise<number> {
  let transitionedCount = 0;

  for (let i = 0; i < maxBatch; i++) {
    const emitted = await db.transaction(async (tx) => {
      // Lock one due non-terminal row with SKIP LOCKED so parallel workers never duplicate a transition
      const [due] = await tx
        .select()
        .from(orders)
        .where(
          and(
            inArray(orders.status, ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY"]),
            lte(orders.nextTransitionAt, now)
          )
        )
        .orderBy(asc(orders.nextTransitionAt))
        .limit(1)
        .for("update", { skipLocked: true });

      if (!due) return null;

      const plan = TRANSITION_PLAN[due.status];
      if (!plan) return null;

      const existingEvents = await tx
        .select()
        .from(orderEvents)
        .where(eq(orderEvents.orderId, due.id))
        .orderBy(asc(orderEvents.sequence));

      const nextSeq = (existingEvents[existingEvents.length - 1]?.sequence ?? 1) + 1;
      const plannedAt = due.nextTransitionAt ?? now;
      const nextTransitionAt =
        plan.next === "DELIVERED" ? null : new Date(plannedAt.getTime() + plan.deltaFromPrevMs);

      const [updated] = await tx
        .update(orders)
        .set({
          status: plan.next,
          nextTransitionAt,
          updatedAt: now
        })
        .where(and(eq(orders.id, due.id), eq(orders.status, due.status)))
        .returning();

      if (!updated) return null;

      const [newEvent] = await tx
        .insert(orderEvents)
        .values({
          orderId: due.id,
          sequence: nextSeq,
          status: plan.next,
          plannedAt,
          occurredAt: now,
          note: plan.note
        })
        .onConflictDoNothing()
        .returning();

      if (!newEvent) return null;

      if (plan.next === "DELIVERED") {
        await recomputePreferencesForUser(tx, due.userId);
      }

      const items = await tx
        .select()
        .from(orderItems)
        .where(eq(orderItems.orderId, due.id))
        .orderBy(asc(orderItems.dishId));

      const orderView = formatOrderView(updated, items, [...existingEvents, newEvent]);
      return {
        orderId: due.id,
        userId: due.userId,
        sequence: nextSeq,
        order: orderView
      } satisfies OrderUpdateEvent;
    });

    if (!emitted) break;
    transitionedCount++;
    orderEventHub.publish(emitted);
  }

  return transitionedCount;
}

export function startSimulatorWorker(
  db: TwiggyDb,
  tickMs: number,
  logger: AppLogger
): { stop: () => void } {
  let stopped = false;
  let running = false;
  let timer: NodeJS.Timeout | null = null;

  const scheduleNext = (delayMs: number) => {
    if (stopped) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      void runCycle();
    }, delayMs);
    timer.unref();
  };

  const hasPendingOrders = async (): Promise<boolean> => {
    const [row] = await db
      .select({ id: orders.id })
      .from(orders)
      .where(inArray(orders.status, ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY"]))
      .limit(1);
    return Boolean(row);
  };

  const runCycle = async () => {
    if (stopped || running) return;
    running = true;
    try {
      const count = await tickSimulatorOnce(db, new Date());
      if (count > 0) logger.info({ count }, "simulator transitioned orders");
      const active = await hasPendingOrders();
      // Pause polling when zero orders are in flight so Neon compute can scale to zero
      if (active) {
        scheduleNext(tickMs);
      } else {
        timer = null;
      }
    } catch (err) {
      logger.error({ err: String(err) }, "simulator tick error");
      scheduleNext(Math.max(tickMs * 3, 10_000));
    } finally {
      running = false;
    }
  };

  const onOrderActive = () => {
    if (!timer && !running && !stopped) {
      scheduleNext(tickMs);
    } else if (timer && !running && !stopped) {
      scheduleNext(Math.min(tickMs, 1000));
    }
  };

  orderEventHub.on("order:active", onOrderActive);
  // One catch-up check on startup in case overdue orders existed before restart
  scheduleNext(500);

  return {
    stop: () => {
      stopped = true;
      orderEventHub.off("order:active", onOrderActive);
      if (timer) clearTimeout(timer);
      timer = null;
    }
  };
}

// Keep sql import checked cleanly via helper for readiness query reuse
export async function checkDbReady(db: TwiggyDb): Promise<boolean> {
  try {
    await db.execute(sql`SELECT 1`);
    return true;
  } catch {
    return false;
  }
}
