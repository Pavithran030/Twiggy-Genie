import { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Clock, ShieldCheck, XCircle } from "lucide-react";
import type { SafetyReceipt } from "@twiggy/contracts";
import { formatINR } from "../lib/api";

interface SafetyReceiptCardProps {
  receipt: SafetyReceipt;
  onConfirm?: () => void;
  onConfirmHighSpend?: () => void;
  onCancel?: () => void;
  busy?: boolean;
  compact?: boolean;
}

export function SafetyReceiptCard({
  receipt,
  onConfirm,
  onConfirmHighSpend,
  onCancel,
  busy = false,
  compact = false
}: SafetyReceiptCardProps) {
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);

  useEffect(() => {
    if (!receipt.expires_at) {
      setSecondsLeft(null);
      return;
    }
    const update = () => {
      const diff = Math.max(
        0,
        Math.floor((new Date(receipt.expires_at!).getTime() - Date.now()) / 1000)
      );
      setSecondsLeft(diff);
    };
    update();
    const id = setInterval(update, 1000);
    return () => clearInterval(id);
  }, [receipt.expires_at]);

  const expired = secondsLeft !== null && secondsLeft <= 0;
  const isPass = receipt.overall_status === "pass" && !expired;
  const isStage1High = receipt.approval_stage === "HIGH_SPEND_REVIEW";
  const isStage2High = receipt.approval_stage === "HIGH_SPEND_APPROVED";

  const formatTimer = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${String(s).padStart(2, "0")}`;
  };

  const rows = [
    {
      label: "Diet",
      passed: receipt.checks.diet.passed,
      value: receipt.checks.diet.effective_diet,
      detail: receipt.checks.diet.detail,
      source: receipt.checks.diet.source
    },
    {
      label: "Declared allergens",
      passed: receipt.checks.declared_allergens.passed,
      value:
        receipt.checks.declared_allergens.matches.length > 0
          ? `Conflict: ${receipt.checks.declared_allergens.matches.join(", ")}`
          : receipt.checks.declared_allergens.excluded.length > 0
            ? `Excluded: ${receipt.checks.declared_allergens.excluded.join(", ")}`
            : "None declared",
      detail:
        receipt.checks.declared_allergens.matches.length === 0
          ? "Zero overlap in catalog metadata"
          : "Blocked by declared allergen conflict",
      source: receipt.checks.declared_allergens.source
    },
    {
      label: "Budget",
      passed: receipt.checks.budget.passed,
      value: `${formatINR(receipt.checks.budget.total_paise)} / ${receipt.checks.budget.exclusive ? "< " : "≤ "}${formatINR(receipt.checks.budget.limit_paise)}`,
      detail:
        receipt.checks.budget.remaining_paise >= 0
          ? `${formatINR(receipt.checks.budget.remaining_paise)} remaining`
          : `${formatINR(Math.abs(receipt.checks.budget.remaining_paise))} over limit`,
      source: receipt.checks.budget.source
    },
    {
      label: "Delivery ETA",
      passed: receipt.checks.eta.passed,
      value: `${receipt.checks.eta.eta_minutes} min`,
      detail: `${receipt.checks.eta.prep_minutes} prep + ${receipt.checks.eta.travel_minutes} travel (${receipt.checks.eta.distance_km} km)${receipt.checks.eta.limit_minutes ? ` • cap ${receipt.checks.eta.limit_minutes}m` : ""}`,
      source: receipt.checks.eta.source
    },
    {
      label: "Restaurant & city",
      passed: receipt.checks.restaurant_open.passed && receipt.checks.city_match.passed,
      value: `${receipt.restaurant_name} (${receipt.restaurant_id})`,
      detail: `${receipt.checks.restaurant_open.is_open ? "Open" : "Closed"} • ${receipt.delivery_city}`,
      source: "server_policy"
    }
  ];

  return (
    <section
      aria-label="Safety Receipt"
      className={`rounded-2xl border ${
        isPass
          ? isStage1High || isStage2High
            ? "border-[#D4943A] bg-[#FFFBF2]"
            : "border-[#B8DEC9] bg-[#F5FBF8]"
          : "border-[#F1B4AD] bg-[#FFF6F5]"
      } ${compact ? "p-3.5" : "p-4"}`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2">
          <ShieldCheck
            className={`h-5 w-5 shrink-0 ${
              isPass ? (isStage1High ? "text-[#A35906]" : "text-[#287A56]") : "text-[#B42318]"
            }`}
          />
          <div>
            <h3 className="text-sm font-semibold text-[#29231E]">Safety receipt</h3>
            <p className="text-xs text-[#6A5D52]">
              Cart v{receipt.cart_version} · Profile v{receipt.profile_version} · Catalog{" "}
              {receipt.catalog_version}
            </p>
          </div>
        </div>
        <div className="flex flex-col items-end gap-1">
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium ${
              expired
                ? "bg-[#FDE8E6] text-[#B42318]"
                : isPass
                  ? isStage1High || isStage2High
                    ? "bg-[#FEF3DC] text-[#A35906]"
                    : "bg-[#E6F4ED] text-[#287A56]"
                  : "bg-[#FDE8E6] text-[#B42318]"
            }`}
          >
            {expired
              ? "Expired"
              : isStage1High
                ? "High spend · Step 1"
                : isStage2High
                  ? "High spend · Step 2"
                  : isPass
                    ? "Checks passed"
                    : "Blocked"}
          </span>
          {secondsLeft !== null && !expired && (
            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#6A5D52] tabular-nums">
              <Clock className="h-3 w-3" />
              {formatTimer(secondsLeft)} left
            </span>
          )}
        </div>
      </div>

      <dl className="mt-3 divide-y divide-[#E6D7C6]/70">
        {rows.map((row) => (
          <div key={row.label} className="flex items-start justify-between gap-3 py-2 text-xs">
            <dt className="flex items-center gap-1.5 font-medium text-[#29231E]">
              {row.passed ? (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#287A56]" />
              ) : (
                <XCircle className="h-3.5 w-3.5 shrink-0 text-[#B42318]" />
              )}
              <span>{row.label}</span>
            </dt>
            <dd className="text-right">
              <div className="font-semibold text-[#29231E] tabular-nums">{row.value}</div>
              <div className="text-[11px] text-[#6A5D52]">{row.detail}</div>
            </dd>
          </div>
        ))}
      </dl>

      {(isStage1High || isStage2High) && !expired && (
        <div className="mt-3 flex items-start gap-2 rounded-xl border border-[#E7C27B] bg-[#FEF3DC] p-2.5 text-xs text-[#7A4104]">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            {isStage1High ? (
              <span>
                Total <strong>{formatINR(receipt.total_paise)}</strong> exceeds ₹2,000. Step 1
                reviews the cart; a second explicit approval is required before placing.
              </span>
            ) : (
              <span>
                Final high-spend confirmation: authorize{" "}
                <strong>{formatINR(receipt.total_paise)}</strong> as a simulated order?
              </span>
            )}
          </div>
        </div>
      )}

      <div className="mt-3 flex items-center justify-between border-t border-[#E6D7C6]/80 pt-3">
        <div>
          <div className="text-[11px] text-[#6A5D52]">Payable total (₹0 fee/tax sim)</div>
          <div className="text-base font-bold text-[#29231E] tabular-nums">
            {formatINR(receipt.total_paise)}
          </div>
        </div>

        {(onConfirm || onConfirmHighSpend || onCancel) && (
          <div className="flex items-center gap-2">
            {onCancel && (
              <button
                type="button"
                onClick={onCancel}
                disabled={busy}
                className="rounded-xl border border-[#E6D7C6] bg-white px-3 py-2 text-xs font-semibold text-[#29231E] hover:bg-[#FAF1E6] disabled:opacity-50"
              >
                Cancel
              </button>
            )}
            {isStage1High && onConfirm && (
              <button
                type="button"
                onClick={onConfirm}
                disabled={busy || !isPass}
                className="rounded-xl bg-[#A35906] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#8A4A05] disabled:opacity-50"
              >
                Continue to Step 2
              </button>
            )}
            {isStage2High && onConfirmHighSpend && (
              <button
                type="button"
                onClick={onConfirmHighSpend}
                disabled={busy || !isPass}
                className="rounded-xl bg-[#C64B2E] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#A63D24] disabled:opacity-50"
              >
                Confirm {formatINR(receipt.total_paise)}
              </button>
            )}
            {!isStage1High && !isStage2High && onConfirm && (
              <button
                type="button"
                onClick={onConfirm}
                disabled={busy || !isPass}
                className="rounded-xl bg-[#287A56] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#206346] disabled:opacity-50"
              >
                Confirm order
              </button>
            )}
          </div>
        )}
      </div>

      <p className="mt-2.5 text-[10px] leading-relaxed text-[#6A5D52]">
        Server-generated from dataset-declared tags at{" "}
        {new Date(receipt.checked_at).toLocaleTimeString()}. Does not certify absence of
        cross-contact or real-world allergens.
      </p>
    </section>
  );
}
