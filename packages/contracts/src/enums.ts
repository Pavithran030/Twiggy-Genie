export const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"] as const;

export type City = (typeof CITIES)[number];

export const CITY_COORDINATES: Record<City, { lat: number; lng: number; label: string }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946, label: "MG Road, Bengaluru (demo center)" },
  Mumbai: { lat: 19.076, lng: 72.8777, label: "Fort, Mumbai (demo center)" },
  Delhi: { lat: 28.6139, lng: 77.209, label: "Connaught Place, Delhi (demo center)" },
  Hyderabad: { lat: 17.385, lng: 78.4867, label: "Abids, Hyderabad (demo center)" },
  Chennai: { lat: 13.0827, lng: 80.2707, label: "Central, Chennai (demo center)" },
  Pune: { lat: 18.5204, lng: 73.8567, label: "Shivajinagar, Pune (demo center)" }
};

export const CUISINES = [
  "South Indian",
  "North Indian",
  "Chinese",
  "Street Food",
  "Healthy",
  "Seafood",
  "Biryani",
  "Desserts"
] as const;

export type Cuisine = (typeof CUISINES)[number];

export const DIETS = ["veg", "jain", "eggetarian", "nonveg"] as const;
export type Diet = (typeof DIETS)[number];

export const VEG_TYPES = ["veg", "egg", "nonveg"] as const;
export type VegType = (typeof VEG_TYPES)[number];

export const ALLERGENS = [
  "dairy",
  "egg",
  "gluten",
  "peanut",
  "shellfish",
  "soy",
  "tree_nut"
] as const;

export type Allergen = (typeof ALLERGENS)[number];

export const ORDER_STATUSES = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CANCELLED"
] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const CANCELLABLE_ORDER_STATUSES: readonly OrderStatus[] = ["PLACED", "ACCEPTED"];

export const APPROVAL_STAGES = ["NORMAL", "HIGH_SPEND_REVIEW", "HIGH_SPEND_APPROVED"] as const;

export type ApprovalStage = (typeof APPROVAL_STAGES)[number];

export const CART_STATUSES = ["ACTIVE", "CHECKED_OUT"] as const;
export type CartStatus = (typeof CART_STATUSES)[number];

export const ERROR_CODES = [
  "AUTH_REQUIRED",
  "FORBIDDEN",
  "NOT_FOUND",
  "INVALID_ARGUMENT",
  "UNSUPPORTED_ALLERGEN",
  "DIET_VIOLATION",
  "ALLERGEN_CONFLICT",
  "RESTAURANT_CLOSED",
  "CITY_MISMATCH",
  "CART_EMPTY",
  "CART_RESTAURANT_CONFLICT",
  "BUDGET_EXCEEDED",
  "ETA_EXCEEDED",
  "STALE_CART",
  "STALE_QUOTE",
  "CONFIRMATION_REQUIRED",
  "CONFIRMATION_EXPIRED",
  "CONFIRMATION_USED",
  "HIGH_SPEND_APPROVAL_REQUIRED",
  "CANCELLATION_NOT_ALLOWED",
  "RATE_LIMITED",
  "TEMPORARY_FAILURE",
  "LLM_NOT_CONFIGURED"
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export const AGENT_STATES = [
  "UNDERSTAND",
  "CLARIFY",
  "SEARCH",
  "ALTERNATIVE",
  "BUILD_CART",
  "PREVIEW",
  "AWAIT_CONFIRM",
  "HIGH_SPEND_REVIEW",
  "PLACE",
  "TRACK"
] as const;

export type AgentState = (typeof AGENT_STATES)[number];

export const AGENT_ACTIONS = [
  "SEARCH",
  "ADD",
  "EDIT_QUANTITY",
  "SWAP",
  "REMOVE",
  "CLEAR",
  "PREVIEW",
  "TRACK",
  "CANCEL",
  "CLARIFY",
  "CHAT"
] as const;

export type AgentAction = (typeof AGENT_ACTIONS)[number];

export const HIGH_SPEND_THRESHOLD_PAISE = 200_000; // ₹2,000.00 strictly greater triggers step-up
export const DEFAULT_BUDGET_PAISE = 50_000; // ₹500.00
export const MAX_BUDGET_RUPEES = 100_000;
export const MAX_BUDGET_PAISE = MAX_BUDGET_RUPEES * 100;
export const MAX_ITEM_QUANTITY = 50;
export const MAX_CART_LINE_ITEMS = 30;
export const DEFAULT_SIMULATOR_SPEED_KPH = 20;
export const DEFAULT_CONFIRMATION_TTL_SECONDS = 300;
export const CATALOG_RESTAURANT_ID_RE = /^R[0-9]{3}$/;
export const CATALOG_DISH_ID_RE = /^D[0-9]{4}$/;

export const ALLERGY_CAVEAT =
  "Checks reflect dataset-declared diet and allergen tags only. Cross-contact and full ingredient lists are not available or medically certified.";
export const SIMULATOR_CAVEAT =
  "Simulated food delivery platform: orders, payments, delivery fees (₹0), and tracking timelines are simulated for demonstration.";
