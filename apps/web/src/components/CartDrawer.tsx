import { Minus, Plus, Shield, ShoppingBag, Trash2 } from "lucide-react";
import type { CartView } from "@twiggy/contracts";
import { formatINR, type UserProfile } from "../lib/api";
import { SafetyReceiptCard } from "./SafetyReceiptCard";

interface CartPanelProps {
  profile: UserProfile;
  cart: CartView | null;
  busy: boolean;
  onUpdateQty: (dishId: string, qty: number) => void;
  onRemove: (dishId: string) => void;
  onClear: () => void;
  onPreview: () => void;
  onConfirmPreview: () => void;
  onConfirmHighSpend: () => void;
  onCancelPreview: () => void;
  errorMsg?: string | null;
}

export function CartPanel({
  profile,
  cart,
  busy,
  onUpdateQty,
  onRemove,
  onClear,
  onPreview,
  onConfirmPreview,
  onConfirmHighSpend,
  onCancelPreview,
  errorMsg
}: CartPanelProps) {
  const budgetUsedPct =
    cart && cart.effective_budget_paise > 0
      ? Math.min(100, Math.round((cart.total_paise / cart.effective_budget_paise) * 100))
      : 0;

  return (
    <div className="flex h-full flex-col gap-4 overflow-y-auto p-4">
      {/* Active Rules Summary */}
      <div className="rounded-2xl border border-[#E6D7C6] bg-[#FAF1E6] p-3">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-[#29231E]">
          <Shield className="h-3.5 w-3.5 text-[#287A56]" />
          <span>Active profile rules</span>
        </div>
        <div className="mt-2 flex flex-wrap gap-1.5 text-[11px]">
          <span className="rounded-full bg-[#E6F4ED] px-2 py-0.5 font-medium text-[#287A56]">
            {profile.diet}
          </span>
          <span className="rounded-full bg-white px-2 py-0.5 font-medium text-[#29231E] ring-1 ring-[#E6D7C6]">
            {profile.address.city}
          </span>
          <span className="rounded-full bg-white px-2 py-0.5 font-medium text-[#29231E] ring-1 ring-[#E6D7C6] tabular-nums">
            Cap {formatINR(profile.default_budget_paise)}
          </span>
          {profile.allergens.map((a) => (
            <span
              key={a}
              className="rounded-full bg-[#FDE8E6] px-2 py-0.5 font-medium text-[#B42318]"
            >
              no {a}
            </span>
          ))}
        </div>
        {cart?.applied_constraints?.max_total_paise &&
          cart.applied_constraints.max_total_paise < profile.default_budget_paise && (
            <p className="mt-2 text-[11px] font-medium text-[#A35906]">
              Request ceiling active: {cart.applied_constraints.max_total_exclusive ? "< " : "≤ "}
              {formatINR(cart.applied_constraints.max_total_paise)}
            </p>
          )}
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="rounded-xl border border-[#F1B4AD] bg-[#FDE8E6] p-3 text-xs text-[#B42318]"
        >
          {errorMsg}
        </div>
      )}

      {/* Cart Items */}
      <div className="flex items-center justify-between">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-[#29231E]">
          <ShoppingBag className="h-4 w-4 text-[#C64B2E]" />
          <span>Live cart</span>
          {cart && (
            <span className="rounded-full bg-[#FAF1E6] px-2 py-0.5 text-[11px] font-medium text-[#6A5D52] tabular-nums">
              v{cart.version}
            </span>
          )}
        </h2>
        {cart && cart.items.length > 0 && (
          <button
            type="button"
            onClick={onClear}
            disabled={busy}
            className="text-xs font-medium text-[#B42318] hover:underline disabled:opacity-50"
          >
            Clear
          </button>
        )}
      </div>

      {!cart || cart.items.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[#D8C5B0] bg-white/60 p-6 text-center">
          <p className="text-sm font-medium text-[#29231E]">Your cart is empty</p>
          <p className="mt-1 text-xs text-[#6A5D52]">
            Ask Genie for a meal or browse eligible dishes in {profile.address.city}.
          </p>
        </div>
      ) : (
        <>
          <div className="rounded-2xl border border-[#E6D7C6] bg-white p-3.5">
            <div className="mb-2 flex items-center justify-between border-b border-[#E6D7C6]/70 pb-2">
              <div>
                <div className="text-xs font-semibold text-[#29231E]">{cart.restaurant_name}</div>
                <div className="text-[11px] text-[#6A5D52]">
                  {cart.restaurant_id} · ETA {cart.eta_minutes} min ({cart.distance_km} km)
                </div>
              </div>
              <span
                className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                  cart.restaurant_is_open
                    ? "bg-[#E6F4ED] text-[#287A56]"
                    : "bg-[#FDE8E6] text-[#B42318]"
                }`}
              >
                {cart.restaurant_is_open ? "Open" : "Closed"}
              </span>
            </div>

            <ul className="divide-y divide-[#E6D7C6]/60">
              {cart.items.map((item) => (
                <li key={item.dish_id} className="flex items-start justify-between gap-2 py-2.5">
                  <div className="min-w-0">
                    <div className="truncate text-xs font-semibold text-[#29231E]">{item.name}</div>
                    <div className="mt-0.5 text-[11px] text-[#6A5D52]">
                      {item.dish_id} · {item.veg_type}
                      {item.jain_friendly ? " (Jain)" : ""} · Spice {item.spice_level}/5
                    </div>
                    <div className="mt-0.5 text-[11px] font-medium text-[#29231E] tabular-nums">
                      {formatINR(item.line_total_paise)}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      aria-label={`Decrease quantity of ${item.name}`}
                      disabled={busy}
                      onClick={() =>
                        item.quantity <= 1
                          ? onRemove(item.dish_id)
                          : onUpdateQty(item.dish_id, item.quantity - 1)
                      }
                      className="flex h-7 w-7 items-center justify-center rounded-lg border border-[#E6D7C6] bg-[#FAF1E6] text-[#29231E] hover:bg-[#EFE1D1] disabled:opacity-50"
                    >
                      <Minus className="h-3 w-3" />
                    </button>
                    <span className="w-6 text-center text-xs font-semibold tabular-nums">
                      {item.quantity}
                    </span>
                    <button
                      type="button"
                      aria-label={`Increase quantity of ${item.name}`}
                      disabled={busy}
                      onClick={() => onUpdateQty(item.dish_id, item.quantity + 1)}
                      className="flex h-7 w-7 items-center justify-center rounded-lg border border-[#E6D7C6] bg-[#FAF1E6] text-[#29231E] hover:bg-[#EFE1D1] disabled:opacity-50"
                    >
                      <Plus className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove ${item.name}`}
                      disabled={busy}
                      onClick={() => onRemove(item.dish_id)}
                      className="ml-0.5 flex h-7 w-7 items-center justify-center rounded-lg text-[#6A5D52] hover:bg-[#FDE8E6] hover:text-[#B42318] disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>

            {/* Budget bar */}
            <div className="mt-3 border-t border-[#E6D7C6]/70 pt-3">
              <div className="flex items-center justify-between text-xs">
                <span className="text-[#6A5D52]">Total (₹0 fee/tax sim)</span>
                <span className="font-bold text-[#29231E] tabular-nums">
                  {formatINR(cart.total_paise)}
                </span>
              </div>
              <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[#FAF1E6]">
                <div
                  className={`h-full rounded-full ${
                    cart.remaining_budget_paise < 0 ? "bg-[#B42318]" : "bg-[#287A56]"
                  }`}
                  style={{ width: `${budgetUsedPct}%` }}
                />
              </div>
              <div className="mt-1 flex justify-between text-[11px] text-[#6A5D52] tabular-nums">
                <span>
                  {cart.remaining_budget_paise >= 0
                    ? `${formatINR(cart.remaining_budget_paise)} left in budget`
                    : `${formatINR(Math.abs(cart.remaining_budget_paise))} over budget`}
                </span>
                <span>Cap {formatINR(cart.effective_budget_paise)}</span>
              </div>
            </div>

            {cart.violations.length > 0 && (
              <div className="mt-3 rounded-xl border border-[#F1B4AD] bg-[#FDE8E6] p-2.5 text-xs text-[#B42318]">
                <div className="font-semibold">Cart requires attention</div>
                <ul className="mt-1 list-disc pl-4 space-y-0.5">
                  {cart.violations.map((v, i) => (
                    <li key={i}>{v.message}</li>
                  ))}
                </ul>
              </div>
            )}

            {!cart.pending_preview && (
              <button
                type="button"
                onClick={onPreview}
                disabled={busy || !cart.eligible_for_preview}
                className="mt-3 w-full rounded-xl bg-[#C64B2E] px-4 py-2.5 text-xs font-semibold text-white hover:bg-[#A63D24] disabled:cursor-not-allowed disabled:opacity-50"
              >
                Review safety receipt & preview
              </button>
            )}
          </div>

          {cart.pending_preview && (
            <SafetyReceiptCard
              receipt={cart.pending_preview.receipt}
              busy={busy}
              onConfirm={onConfirmPreview}
              onConfirmHighSpend={onConfirmHighSpend}
              onCancel={onCancelPreview}
              compact
            />
          )}
        </>
      )}

      <p className="mt-auto text-[10px] leading-relaxed text-[#6A5D52]">
        Editing your cart invalidates any active checkout confirmation automatically.
      </p>
    </div>
  );
}
