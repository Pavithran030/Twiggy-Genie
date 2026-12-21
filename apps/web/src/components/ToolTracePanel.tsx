import { useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Loader2,
  ShieldAlert
} from "lucide-react";

export interface TraceItem {
  id: string;
  tool: string;
  summary: string;
  status: "running" | "completed" | "blocked";
  duration_ms?: number;
  reason_code?: string;
  detail?: unknown;
}

const TOOL_LABELS: Record<string, string> = {
  search_restaurants: "Searching restaurants",
  get_menu: "Reading menu",
  add_to_cart: "Adding to cart",
  update_cart: "Updating cart",
  view_cart: "Checking cart",
  preview_order: "Building safety receipt",
  place_order: "Placing confirmed order",
  track_order: "Tracking order",
  cancel_order: "Cancelling order",
  policy_guard: "Safety policy guard"
};

export function ToolTracePanel({ items }: { items: TraceItem[] }) {
  const [expanded, setExpanded] = useState<string | null>(null);
  if (items.length === 0) return null;

  return (
    <div className="mt-2 rounded-xl border border-[#E6D7C6] bg-[#FAF1E6]/70 p-2.5">
      <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-[#6A5D52]">
        <span>Live MCP activity trace ({items.length})</span>
      </div>
      <ul className="space-y-1">
        {items.map((item) => {
          const isOpen = expanded === item.id;
          return (
            <li key={item.id} className="rounded-lg bg-white/80 text-xs">
              <button
                type="button"
                onClick={() => setExpanded(isOpen ? null : item.id)}
                className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left"
              >
                <span className="flex min-w-0 items-center gap-2">
                  {item.status === "running" && (
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#C64B2E]" />
                  )}
                  {item.status === "completed" && (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#287A56]" />
                  )}
                  {item.status === "blocked" && (
                    <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-[#B42318]" />
                  )}
                  <span className="truncate font-medium text-[#29231E]">
                    {TOOL_LABELS[item.tool] ?? item.tool}
                  </span>
                  <span className="hidden truncate text-[#6A5D52] sm:inline">{item.summary}</span>
                </span>
                <span className="flex shrink-0 items-center gap-1.5 text-[11px] text-[#6A5D52] tabular-nums">
                  {item.reason_code && (
                    <span className="rounded bg-[#FDE8E6] px-1.5 py-0.5 font-medium text-[#B42318]">
                      {item.reason_code}
                    </span>
                  )}
                  {item.duration_ms !== undefined && <span>{item.duration_ms}ms</span>}
                  {isOpen ? (
                    <ChevronDown className="h-3 w-3" />
                  ) : (
                    <ChevronRight className="h-3 w-3" />
                  )}
                </span>
              </button>
              {isOpen && (
                <div className="border-t border-[#E6D7C6] px-2.5 py-2">
                  {item.status === "blocked" && (
                    <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-[#B42318]">
                      <AlertCircle className="h-3.5 w-3.5" />
                      <span>Blocked safely by deterministic policy</span>
                    </div>
                  )}
                  <pre className="max-h-40 overflow-auto rounded bg-[#FAF1E6] p-2 text-[11px] text-[#29231E]">
                    {JSON.stringify(item.detail ?? { summary: item.summary }, null, 2)}
                  </pre>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
