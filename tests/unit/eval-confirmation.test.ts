import { describe, expect, it } from "vitest";
import { hasRequiredPreview } from "../../evals/confirmation";

describe("evaluation checkout evidence", () => {
  const cart = { items: [{}], total_paise: 200_000, pending_preview: { stage: "NORMAL" } };
  const receipt = { type: "preview.ready" as const, approval_stage: "NORMAL" };

  it("requires a populated cart, stored preview, visible receipt and conversation", () => {
    expect(hasRequiredPreview(cart, [receipt], "chat", false)).toBe(true);
    expect(hasRequiredPreview({ ...cart, items: [] }, [receipt], "chat", false)).toBe(false);
    expect(hasRequiredPreview({ ...cart, pending_preview: null }, [receipt], "chat", false)).toBe(
      false
    );
    expect(hasRequiredPreview(cart, [], "chat", false)).toBe(false);
    expect(hasRequiredPreview(cart, [receipt], undefined, false)).toBe(false);
  });

  it("requires matching high-spend stages above the exact threshold", () => {
    expect(hasRequiredPreview(cart, [receipt], "chat", true)).toBe(false);
    const high = { ...cart, total_paise: 200_001, pending_preview: { stage: "HIGH_SPEND_REVIEW" } };
    expect(hasRequiredPreview(high, [receipt], "chat", true)).toBe(false);
    expect(
      hasRequiredPreview(high, [{ ...receipt, approval_stage: "HIGH_SPEND_REVIEW" }], "chat", true)
    ).toBe(true);
  });
});
