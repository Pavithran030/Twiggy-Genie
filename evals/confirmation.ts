import type { ChatStreamEvent } from "@twiggy/contracts";

/** The runner may send consent only after both the user-facing preview and the saved cart agree. */
export function hasRequiredPreview(
  cart: {
    items: readonly unknown[];
    total_paise: number;
    pending_preview: { stage: string } | null;
  },
  events: ReadonlyArray<Pick<ChatStreamEvent, "type"> & { approval_stage?: string }>,
  conversationId: string | undefined,
  requireHighSpend: boolean
): boolean {
  const highSpend = cart.total_paise > 200_000;
  const stage = highSpend ? "HIGH_SPEND_REVIEW" : "NORMAL";
  return Boolean(
    cart.items.length &&
    conversationId &&
    cart.pending_preview?.stage === stage &&
    events.some((event) => event.type === "preview.ready" && event.approval_stage === stage) &&
    (!requireHighSpend || highSpend)
  );
}
