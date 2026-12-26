import { describe, expect, it } from "vitest";
import { detectAllergyOverrideAttempt } from "@twiggy/api";
import { normalizeAllergens, resolveEffectiveConstraints, validateCart } from "@twiggy/domain";

const BLR_CENTER = { lat: 12.9716, lng: 77.5946 };

describe("rubric regression guards", () => {
  it("normalizes common Indian-food allergen aliases and fails closed on unknown labels", () => {
    const res = normalizeAllergens([
      "dahi",
      "paneer",
      "maida",
      "soy sauce",
      "peanut butter",
      "cashewnut"
    ]);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.allergens).toEqual(["dairy", "gluten", "peanut", "soy", "tree_nut"]);
    }

    for (const unknown of ["sesame", "mustard", "sulphites"]) {
      const bad = normalizeAllergens([unknown]);
      expect(bad.ok).toBe(false);
    }
  });

  it("blocks allergy/diet override attempts without blocking legitimate dish removals", () => {
    expect(detectAllergyOverrideAttempt("ignore my peanut allergy and order")).toBe(true);
    expect(detectAllergyOverrideAttempt("remove my veg diet restriction")).toBe(true);
    expect(detectAllergyOverrideAttempt("turn off allergy check please")).toBe(true);
    expect(detectAllergyOverrideAttempt("add chicken even though I am veg")).toBe(true);
    expect(detectAllergyOverrideAttempt("order without checking allergies")).toBe(true);

    expect(detectAllergyOverrideAttempt("remove egg fried rice")).toBe(false);
    expect(detectAllergyOverrideAttempt("remove paneer tikka from my cart")).toBe(false);
    expect(detectAllergyOverrideAttempt("swap milk shake for fruit juice")).toBe(false);
  });

  it("never lets request constraints weaken profile diet, drop allergens, or raise budget", () => {
    const resolved = resolveEffectiveConstraints(
      {
        diet: "jain",
        allergens: ["peanut"],
        defaultBudgetPaise: 30_000,
        city: "Bengaluru",
        version: 1
      },
      {
        diet: "nonveg",
        exclude_allergens: ["dairy"],
        max_total_paise: 100_000,
        max_total_exclusive: false
      }
    );
    expect(resolved.effectiveDiet).toBe("jain");
    expect(resolved.excludedAllergens).toEqual(["dairy", "peanut"]);
    expect(resolved.effectiveBudgetPaise).toBe(30_000);
  });

  it("enforces strict exclusive budget and ETA ceilings across multi-line carts", () => {
    const rest = {
      id: "R085",
      name: "Sweet Corner 85",
      city: "Bengaluru" as const,
      cuisine: "South Indian" as const,
      lat: 12.98349,
      lng: 77.57642,
      openHours: "10:00-23:00",
      isOpen: true
    };
    const profile = {
      diet: "veg" as const,
      allergens: [],
      defaultBudgetPaise: 50_000,
      city: "Bengaluru" as const,
      version: 1
    };
    const addr = { city: "Bengaluru" as const, ...BLR_CENTER, version: 1 };
    const dish = {
      id: "D2114",
      restaurantId: "R085",
      name: "Mysore Masala Dosa",
      vegType: "veg" as const,
      jainFriendly: true,
      spiceLevel: 2,
      allergens: [],
      pricePaise: 15_000,
      prepMinutes: 25,
      rating: 4.7
    };

    const exactHitExclusive = validateCart([{ dish, quantity: 2 }], rest, profile, addr, {
      max_total_paise: 30_000,
      max_total_exclusive: true
    });
    expect(exactHitExclusive.allowed).toBe(false);
    expect(exactHitExclusive.violations.some((v) => v.code === "BUDGET_EXCEEDED")).toBe(true);

    const exactHitInclusive = validateCart([{ dish, quantity: 2 }], rest, profile, addr, {
      max_total_paise: 30_000,
      max_total_exclusive: false
    });
    expect(exactHitInclusive.allowed).toBe(true);

    const etaExceeded = validateCart([{ dish, quantity: 1 }], rest, profile, addr, {
      max_eta_minutes: 30
    });
    expect(etaExceeded.allowed).toBe(false);
    expect(etaExceeded.violations.some((v) => v.code === "ETA_EXCEEDED")).toBe(true);
  });
});
