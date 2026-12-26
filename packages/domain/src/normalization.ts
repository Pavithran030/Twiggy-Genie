import { ALLERGENS, type Allergen, type Diet } from "@twiggy/contracts";

const ALLERGEN_SET = new Set<string>(ALLERGENS);

const ALLERGEN_ALIAS_MAP: Record<string, readonly Allergen[]> = {
  // Canonical
  dairy: ["dairy"],
  egg: ["egg"],
  gluten: ["gluten"],
  peanut: ["peanut"],
  shellfish: ["shellfish"],
  soy: ["soy"],
  tree_nut: ["tree_nut"],

  // English aliases
  milk: ["dairy"],
  lactose: ["dairy"],
  cheese: ["dairy"],
  butter: ["dairy"],
  ghee: ["dairy"],
  cream: ["dairy"],
  curd: ["dairy"],
  dahi: ["dairy"],
  yogurt: ["dairy"],
  yoghurt: ["dairy"],
  paneer: ["dairy"],
  malai: ["dairy"],
  makkhan: ["dairy"],
  khoya: ["dairy"],
  mawa: ["dairy"],
  whey: ["dairy"],
  casein: ["dairy"],
  eggs: ["egg"],
  wheat: ["gluten"],
  maida: ["gluten"],
  atta: ["gluten"],
  peanuts: ["peanut"],
  "peanut butter": ["peanut"],
  groundnut: ["peanut"],
  groundnuts: ["peanut"],
  shellfishes: ["shellfish"],
  prawn: ["shellfish"],
  prawns: ["shellfish"],
  shrimp: ["shellfish"],
  crab: ["shellfish"],
  lobster: ["shellfish"],
  soya: ["soy"],
  soybean: ["soy"],
  soybeans: ["soy"],
  soyabean: ["soy"],
  soyabeans: ["soy"],
  "soy sauce": ["soy"],
  "soya sauce": ["soy"],
  tofu: ["soy"],
  "tree nut": ["tree_nut"],
  "tree nuts": ["tree_nut"],
  treenut: ["tree_nut"],
  treenuts: ["tree_nut"],
  "tree-nut": ["tree_nut"],
  "tree-nuts": ["tree_nut"],
  almond: ["tree_nut"],
  almonds: ["tree_nut"],
  cashew: ["tree_nut"],
  cashews: ["tree_nut"],
  "cashew nut": ["tree_nut"],
  "cashew nuts": ["tree_nut"],
  cashewnut: ["tree_nut"],
  cashewnuts: ["tree_nut"],
  walnut: ["tree_nut"],
  walnuts: ["tree_nut"],
  pistachio: ["tree_nut"],
  pistachios: ["tree_nut"],
  // Conservative expansion for ambiguous "nuts"
  nut: ["peanut", "tree_nut"],
  nuts: ["peanut", "tree_nut"],

  // Hinglish / Hindi aliases
  moongfali: ["peanut"],
  mungfali: ["peanut"],
  moongphali: ["peanut"],
  singdana: ["peanut"],
  doodh: ["dairy"],
  dudh: ["dairy"],
  anda: ["egg"],
  ande: ["egg"],
  gehu: ["gluten"],
  jhinga: ["shellfish"],
  badam: ["tree_nut"],
  kaju: ["tree_nut"],
  akhrot: ["tree_nut"],
  pista: ["tree_nut"]
};

export interface NormalizeAllergensResult {
  ok: true;
  allergens: Allergen[];
  expandedAliases: Array<{ input: string; mapped: readonly Allergen[] }>;
}

export interface NormalizeAllergensError {
  ok: false;
  unsupported: string[];
}

export function normalizeAllergens(
  inputs: readonly string[]
): NormalizeAllergensResult | NormalizeAllergensError {
  const normalized = new Set<Allergen>();
  const unsupported: string[] = [];
  const expandedAliases: Array<{ input: string; mapped: readonly Allergen[] }> = [];

  for (const raw of inputs) {
    if (typeof raw !== "string") {
      unsupported.push(String(raw));
      continue;
    }
    const key = raw.trim().toLowerCase().replace(/\s+/g, " ");
    if (!key) continue;

    const mapped = ALLERGEN_ALIAS_MAP[key];
    if (mapped) {
      for (const a of mapped) normalized.add(a);
      if (!(mapped.length === 1 && mapped[0] === key)) {
        expandedAliases.push({ input: raw, mapped });
      }
      continue;
    }
    if (ALLERGEN_SET.has(key)) {
      normalized.add(key as Allergen);
      continue;
    }
    unsupported.push(raw);
  }

  if (unsupported.length > 0) {
    return { ok: false, unsupported };
  }

  return {
    ok: true,
    allergens: [...normalized].sort(),
    expandedAliases
  };
}

export function isKnownAllergen(value: string): value is Allergen {
  return ALLERGEN_SET.has(value);
}

const DIET_ALIAS_MAP: Record<string, Diet> = {
  veg: "veg",
  vegetarian: "veg",
  shakahari: "veg",
  jain: "jain",
  "jain-friendly": "jain",
  "jain friendly": "jain",
  egg: "eggetarian",
  eggetarian: "eggetarian",
  nonveg: "nonveg",
  "non-veg": "nonveg",
  "non veg": "nonveg",
  nonvegetarian: "nonveg",
  "non-vegetarian": "nonveg"
};

export function normalizeDiet(raw: string): Diet | null {
  const key = raw.trim().toLowerCase().replace(/\s+/g, " ");
  return DIET_ALIAS_MAP[key] ?? null;
}

export function normalizeTextForMatch(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ");
}
