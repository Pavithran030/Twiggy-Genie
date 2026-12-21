import { useEffect, useState } from "react";
import { CheckCircle2, Clock, Package, XCircle } from "lucide-react";
import type { OrderStatus, OrderView } from "@twiggy/contracts";
import { api, formatINR } from "../lib/api";

const STEPS: OrderStatus[] = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];

const STEP_LABELS: Record<OrderStatus, string> = {
  PLACED: "Placed",
  ACCEPTED: "Accepted",
  PREPARING: "Preparing",
  OUT_FOR_DELIVERY: "Out for delivery",
  DELIVERED: "Delivered",
  CANCELLED: "Cancelled"
};

export function OrdersPage({
  orders,
  onOrdersChange
}: {
  orders: OrderView[];
  onOrdersChange: (next: OrderView[]) => void;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(orders[0]?.order_id ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedId && orders[0]) setSelectedId(orders[0].order_id);
  }, [orders, selectedId]);

  // Live SSE tracking for selected non-terminal order + periodic poll fallback
  useEffect(() => {
    if (!selectedId) return;
    const current = orders.find((o) => o.order_id === selectedId);
    if (current && (current.status === "DELIVERED" || current.status === "CANCELLED")) return;

    const es = new EventSource(`/api/orders/${encodeURIComponent(selectedId)}/events`, {
      withCredentials: true
    });

    const handleSnapshot = (ev: MessageEvent) => {
      try {
        const updated = JSON.parse(ev.data) as OrderView;
        onOrdersChange(orders.map((o) => (o.order_id === updated.order_id ? updated : o)));
      } catch {
        // ignore
      }
    };

    es.addEventListener("order.updated", handleSnapshot);

    const poll = setInterval(() => {
      api
        .listOrders()
        .then(onOrdersChange)
        .catch(() => undefined);
    }, 5000);

    return () => {
      es.close();
      clearInterval(poll);
    };
  }, [selectedId, orders, onOrdersChange]);

  const handleCancel = async (orderId: string) => {
    setBusy(true);
    setError(null);
    try {
      const updated = await api.cancelOrder(orderId, "Cancelled from Orders view");
      onOrdersChange(orders.map((o) => (o.order_id === updated.order_id ? updated : o)));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not cancel order.");
    } finally {
      setBusy(false);
    }
  };

  if (orders.length === 0) {
    return (
      <div className="mx-auto max-w-3xl p-6">
        <h1 className="font-display text-2xl font-semibold text-[#29231E]">Orders</h1>
        <div className="mt-6 rounded-2xl border border-dashed border-[#D8C5B0] bg-white p-10 text-center">
          <Package className="mx-auto h-8 w-8 text-[#C64B2E]" />
          <p className="mt-3 text-sm font-semibold text-[#29231E]">No orders placed yet</p>
          <p className="mt-1 text-xs text-[#6A5D52]">
            Confirm a cart preview in Genie or Browse Menu to start live simulated tracking.
          </p>
        </div>
      </div>
    );
  }

  const active = orders.find((o) => o.order_id === selectedId) ?? orders[0]!;
  const activeStepIdx = STEPS.indexOf(active.status);

  return (
    <div className="mx-auto max-w-5xl p-4 sm:p-6">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="font-display text-2xl font-semibold text-[#29231E]">Orders</h1>
          <p className="text-xs text-[#6A5D52]">
            Live Server-Sent Events backed by PostgreSQL simulator worker (accelerated demo
            timeline: ~75s).
          </p>
        </div>
        <span className="rounded-full bg-[#FEF3DC] px-2.5 py-1 text-xs font-medium text-[#A35906]">
          Simulated lifecycle
        </span>
      </div>

      {error && (
        <div
          role="alert"
          className="mt-4 rounded-xl border border-[#F1B4AD] bg-[#FDE8E6] p-3 text-xs text-[#B42318]"
        >
          {error}
        </div>
      )}

      <div className="mt-6 grid gap-5 lg:grid-cols-[300px_1fr]">
        <div className="space-y-2">
          {orders.map((o) => (
            <button
              key={o.order_id}
              type="button"
              onClick={() => setSelectedId(o.order_id)}
              className={`w-full rounded-2xl border p-3.5 text-left transition ${
                o.order_id === active.order_id
                  ? "border-[#C64B2E] bg-white shadow-sm"
                  : "border-[#E6D7C6] bg-[#FAF1E6]/70 hover:bg-white"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-xs font-semibold text-[#29231E]">
                  {o.restaurant_name}
                </span>
                <span className="text-xs font-bold text-[#29231E] tabular-nums">
                  {formatINR(o.total_paise)}
                </span>
              </div>
              <div className="mt-1 flex items-center justify-between text-[11px] text-[#6A5D52]">
                <span>{o.order_id.slice(0, 8)}</span>
                <span
                  className={`rounded-full px-2 py-0.5 font-medium ${
                    o.status === "CANCELLED"
                      ? "bg-[#FDE8E6] text-[#B42318]"
                      : o.status === "DELIVERED"
                        ? "bg-[#E6F4ED] text-[#287A56]"
                        : "bg-[#FEF3DC] text-[#A35906]"
                  }`}
                >
                  {STEP_LABELS[o.status]}
                </span>
              </div>
            </button>
          ))}
        </div>

        <div className="rounded-2xl border border-[#E6D7C6] bg-white p-5">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#E6D7C6] pb-4">
            <div>
              <h2 className="font-display text-lg font-semibold text-[#29231E]">
                {active.restaurant_name} ({active.restaurant_id})
              </h2>
              <p className="text-xs text-[#6A5D52]">
                Order {active.order_id} · {active.delivery_city} · Simulated ETA{" "}
                {active.eta_minutes} min
              </p>
            </div>
            {active.can_cancel && (
              <button
                type="button"
                disabled={busy}
                onClick={() => handleCancel(active.order_id)}
                className="rounded-xl border border-[#F1B4AD] bg-[#FDE8E6] px-3 py-1.5 text-xs font-semibold text-[#B42318] hover:bg-[#FAD2CE] disabled:opacity-50"
              >
                Cancel order
              </button>
            )}
          </div>

          {active.status === "CANCELLED" ? (
            <div className="mt-4 flex items-center gap-2 rounded-xl bg-[#FDE8E6] p-3 text-xs text-[#B42318]">
              <XCircle className="h-4 w-4 shrink-0" />
              <span>Order cancelled: {active.cancel_reason ?? "No reason specified"}</span>
            </div>
          ) : (
            <ol className="mt-5 grid gap-2 sm:grid-cols-5">
              {STEPS.map((step, idx) => {
                const done = activeStepIdx >= idx;
                return (
                  <li
                    key={step}
                    className={`rounded-xl border p-2.5 text-center text-xs ${
                      done
                        ? "border-[#B8DEC9] bg-[#E6F4ED] text-[#287A56]"
                        : "border-[#E6D7C6] bg-[#FAF1E6]/50 text-[#6A5D52]"
                    }`}
                  >
                    {done ? (
                      <CheckCircle2 className="mx-auto mb-1 h-4 w-4" />
                    ) : (
                      <Clock className="mx-auto mb-1 h-4 w-4 opacity-60" />
                    )}
                    <div className="font-semibold">{STEP_LABELS[step]}</div>
                  </li>
                );
              })}
            </ol>
          )}

          <div className="mt-6 grid gap-5 md:grid-cols-2">
            <div>
              <h3 className="text-xs font-semibold text-[#29231E]">Immutable item snapshot</h3>
              <ul className="mt-2 divide-y divide-[#E6D7C6]/60 text-xs">
                {active.items.map((item) => (
                  <li key={item.dish_id} className="flex justify-between py-2">
                    <span>
                      {item.quantity}× {item.name} ({item.dish_id})
                    </span>
                    <span className="font-semibold tabular-nums">
                      {formatINR(item.line_total_paise)}
                    </span>
                  </li>
                ))}
              </ul>
              <div className="mt-2 flex justify-between border-t border-[#E6D7C6] pt-2 text-sm font-bold tabular-nums">
                <span>Total</span>
                <span>{formatINR(active.total_paise)}</span>
              </div>
            </div>

            <div>
              <h3 className="text-xs font-semibold text-[#29231E]">Persisted event log</h3>
              <ol className="mt-2 space-y-2 text-xs">
                {active.status_timeline.map((ev) => (
                  <li key={ev.sequence} className="rounded-lg bg-[#FAF1E6]/70 px-3 py-2">
                    <div className="flex justify-between font-medium text-[#29231E]">
                      <span>{STEP_LABELS[ev.status]}</span>
                      <span className="text-[11px] text-[#6A5D52] tabular-nums">
                        {new Date(ev.occurred_at).toLocaleTimeString()}
                      </span>
                    </div>
                    {ev.note && <div className="mt-0.5 text-[11px] text-[#6A5D52]">{ev.note}</div>}
                  </li>
                ))}
              </ol>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
