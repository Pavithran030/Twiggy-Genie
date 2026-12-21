import * as z from "zod/v4";
import {
  ALLERGENS,
  APPROVAL_STAGES,
  CATALOG_DISH_ID_RE,
  CATALOG_RESTAURANT_ID_RE,
  CITIES,
  CUISINES,
  DIETS,
  ERROR_CODES,
  MAX_BUDGET_RUPEES,
  MAX_ITEM_QUANTITY,
  ORDER_STATUSES,
  VEG_TYPES
} from "./enums.js";

export const citySchema = z.enum(CITIES);
export const cuisineSchema = z.enum(CUISINES);
export const dietSchema = z.enum(DIETS);
export const vegTypeSchema = z.enum(VEG_TYPES);
export const allergenSchema = z.enum(ALLERGENS);
export const orderStatusSchema = z.enum(ORDER_STATUSES);
export const approvalStageSchema = z.enum(APPROVAL_STAGES);
export const errorCodeSchema = z.enum(ERROR_CODES);

export const restaurantIdSchema = z
  .string()
  .regex(CATALOG_RESTAURANT_ID_RE, "Restaurant ID must match format R001–R120");
export const dishIdSchema = z
  .string()
  .regex(CATALOG_DISH_ID_RE, "Dish ID must match format D0001–D3000");

export const rupeesSchema = z
  .number()
  .finite()
  .positive("Amount must be greater than zero")
  .max(MAX_BUDGET_RUPEES, `Amount must not exceed ₹${MAX_BUDGET_RUPEES}`);

export const rawAllergenInputSchema = z.string().trim().min(1).max(60);

// ---- Auth & Profile schemas ----

export const signupSchema = z.strictObject({
  email: z.email().max(254),
  password: z.string().min(8, "Password must be at least 8 characters").max(128),
  diet: dietSchema.default("veg"),
  allergens: z.array(rawAllergenInputSchema).max(20).default([]),
  city: citySchema,
  address_label: z.string().trim().min(1).max(80).default("Home"),
  address_line: z.string().trim().min(2).max(240).optional(),
  lat: z.number().finite().min(-90).max(90).optional(),
  lng: z.number().finite().min(-180).max(180).optional(),
  budget: rupeesSchema.default(500)
});

export const loginSchema = z.strictObject({
  email: z.email().max(254),
  password: z.string().min(1).max(128)
});

export const updateProfileSchema = z
  .strictObject({
    diet: dietSchema.optional(),
    allergens: z.array(rawAllergenInputSchema).max(20).optional(),
    default_budget: rupeesSchema.optional(),
    memory_opt_in: z.boolean().optional()
  })
  .refine(
    (v) =>
      v.diet !== undefined ||
      v.allergens !== undefined ||
      v.default_budget !== undefined ||
      v.memory_opt_in !== undefined,
    { message: "Provide at least one field to update" }
  );

export const createAddressSchema = z.strictObject({
  label: z.string().trim().min(1).max(80).default("Home"),
  city: citySchema,
  address_line: z.string().trim().min(2).max(240),
  lat: z.number().finite().min(-90).max(90).optional(),
  lng: z.number().finite().min(-180).max(180).optional(),
  make_default: z.boolean().default(true)
});

export const updateAddressSchema = z
  .strictObject({
    label: z.string().trim().min(1).max(80).optional(),
    city: citySchema.optional(),
    address_line: z.string().trim().min(2).max(240).optional(),
    lat: z.number().finite().min(-90).max(90).optional(),
    lng: z.number().finite().min(-180).max(180).optional(),
    make_default: z.boolean().optional()
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), {
    message: "Provide at least one address field to update"
  });

// Exact evaluator contract: POST /api/eval/token
export const evalTokenRequestSchema = z.strictObject({
  diet: dietSchema,
  allergens: z.array(rawAllergenInputSchema).max(20).default([]),
  city: citySchema,
  budget: rupeesSchema.default(500)
});

export const createMcpTokenSchema = z.strictObject({
  label: z.string().trim().min(1).max(80).default("External MCP Client"),
  ttl_hours: z.number().int().min(1).max(72).default(24)
});

// ---- Constraint Ledger & Safety Receipt ----

export const constraintSourceSchema = z.enum([
  "authenticated_profile",
  "user_request",
  "confirmed_cart",
  "server_policy"
]);

export const requestConstraintsSchema = z.object({
  diet: dietSchema.optional(),
  exclude_allergens: z.array(allergenSchema).default([]),
  max_total_paise: z
    .number()
    .int()
    .positive()
    .max(MAX_BUDGET_RUPEES * 100)
    .optional(),
  max_total_exclusive: z.boolean().default(false),
  max_eta_minutes: z.number().int().min(1).max(240).optional(),
  min_spice: z.number().int().min(0).max(5).optional(),
  max_spice: z.number().int().min(0).max(5).optional(),
  cuisine: cuisineSchema.optional(),
  sources: z.record(z.string(), constraintSourceSchema).default({})
});

export type RequestConstraints = z.infer<typeof requestConstraintsSchema>;

export const policyCheckItemSchema = z.object({
  rule: z.string(),
  label: z.string(),
  status: z.enum(["pass", "blocked", "unknown"]),
  passed: z.boolean(),
  source: constraintSourceSchema,
  reason_code: z.string().optional(),
  detail: z.string().optional(),
  checked_at: z.string()
});

export type PolicyCheckItem = z.infer<typeof policyCheckItemSchema>;

export const policyViolationSchema = z.object({
  code: errorCodeSchema,
  message: z.string(),
  dish_id: z.string().optional(),
  conflicts: z.array(z.string()).optional(),
  actual: z.number().optional(),
  limit: z.number().optional(),
  suggested_action: z.string().optional()
});

export type PolicyViolation = z.infer<typeof policyViolationSchema>;

export const receiptCheckSummarySchema = z.object({
  diet: z.object({
    passed: z.boolean(),
    effective_diet: dietSchema,
    source: constraintSourceSchema,
    detail: z.string()
  }),
  declared_allergens: z.object({
    passed: z.boolean(),
    excluded: z.array(allergenSchema),
    matches: z.array(allergenSchema),
    source: constraintSourceSchema
  }),
  budget: z.object({
    passed: z.boolean(),
    total_paise: z.number().int().nonnegative(),
    limit_paise: z.number().int().positive(),
    remaining_paise: z.number().int(),
    exclusive: z.boolean(),
    source: constraintSourceSchema
  }),
  eta: z.object({
    passed: z.boolean(),
    eta_minutes: z.number().int().nonnegative(),
    prep_minutes: z.number().int().nonnegative(),
    travel_minutes: z.number().int().nonnegative(),
    distance_km: z.number().nonnegative(),
    limit_minutes: z.number().int().positive().nullable(),
    source: constraintSourceSchema
  }),
  restaurant_open: z.object({
    passed: z.boolean(),
    restaurant_id: z.string(),
    is_open: z.boolean(),
    open_hours: z.string()
  }),
  city_match: z.object({
    passed: z.boolean(),
    restaurant_city: citySchema,
    delivery_city: citySchema
  })
});

export const safetyReceiptSchema = z.object({
  receipt_id: z.string(),
  overall_status: z.enum(["pass", "blocked"]),
  checked_at: z.string(),
  catalog_version: z.string(),
  profile_version: z.number().int().positive(),
  address_version: z.number().int().positive(),
  cart_id: z.string(),
  cart_version: z.number().int().nonnegative(),
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  delivery_city: citySchema,
  subtotal_paise: z.number().int().nonnegative(),
  delivery_fee_paise: z.number().int().nonnegative(),
  taxes_paise: z.number().int().nonnegative(),
  total_paise: z.number().int().nonnegative(),
  total_rupees: z.number().nonnegative(),
  approval_stage: approvalStageSchema,
  requires_extra_confirmation: z.boolean(),
  expires_at: z.string().nullable(),
  checks: receiptCheckSummarySchema,
  detailed_checks: z.array(policyCheckItemSchema),
  violations: z.array(policyViolationSchema),
  caveats: z.array(z.string())
});

export type SafetyReceipt = z.infer<typeof safetyReceiptSchema>;

// ---- Shared API envelope ----

export const apiErrorPayloadSchema = z.object({
  code: errorCodeSchema,
  message: z.string(),
  details: z.record(z.string(), z.unknown()).optional(),
  suggested_action: z.string().optional()
});

export type ApiErrorPayload = z.infer<typeof apiErrorPayloadSchema>;

// ---- Catalog / Cart / Order DTO schemas ----

export const matchedDishSchema = z.object({
  dish_id: z.string(),
  name: z.string(),
  veg_type: vegTypeSchema,
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(allergenSchema),
  price: z.number().nonnegative(),
  price_paise: z.number().int().nonnegative(),
  prep_minutes: z.number().int().nonnegative(),
  eta_minutes: z.number().int().nonnegative(),
  rating: z.number().min(0).max(5),
  eligible: z.boolean(),
  blocked_reasons: z.array(z.string()),
  score: z.number().optional(),
  match_reasons: z.array(z.string()).optional()
});

export type MatchedDish = z.infer<typeof matchedDishSchema>;

export const restaurantSummarySchema = z.object({
  restaurant_id: z.string(),
  name: z.string(),
  city: citySchema,
  cuisine: cuisineSchema,
  safe_description: z.string(),
  rating: z.number().min(0).max(5),
  price_band: z.number().int().min(1).max(4),
  open_hours: z.string(),
  is_open: z.boolean(),
  distance_km: z.number().nonnegative(),
  travel_minutes: z.number().int().nonnegative(),
  eta_minutes: z.number().int().nonnegative(),
  min_price: z.number().nonnegative().nullable(),
  min_price_paise: z.number().int().nonnegative().nullable(),
  matched_dishes: z.array(matchedDishSchema),
  match_type: z.enum(["exact", "fuzzy", "filter"]).default("filter")
});

export type RestaurantSummary = z.infer<typeof restaurantSummarySchema>;

export const cartItemViewSchema = z.object({
  dish_id: z.string(),
  restaurant_id: z.string(),
  name: z.string(),
  veg_type: vegTypeSchema,
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(allergenSchema),
  quantity: z.number().int().min(1).max(MAX_ITEM_QUANTITY),
  unit_price_paise: z.number().int().nonnegative(),
  unit_price: z.number().nonnegative(),
  line_total_paise: z.number().int().nonnegative(),
  line_total: z.number().nonnegative(),
  prep_minutes: z.number().int().nonnegative(),
  rating: z.number().min(0).max(5)
});

export type CartItemView = z.infer<typeof cartItemViewSchema>;

export const cartViewSchema = z.object({
  cart_id: z.string(),
  version: z.number().int().nonnegative(),
  status: z.enum(["ACTIVE", "CHECKED_OUT"]),
  restaurant_id: z.string().nullable(),
  restaurant_name: z.string().nullable(),
  restaurant_is_open: z.boolean().nullable(),
  city: citySchema,
  items: z.array(cartItemViewSchema),
  item_count: z.number().int().nonnegative(),
  subtotal_paise: z.number().int().nonnegative(),
  delivery_fee_paise: z.number().int().nonnegative(),
  taxes_paise: z.number().int().nonnegative(),
  total_paise: z.number().int().nonnegative(),
  total: z.number().nonnegative(),
  budget_paise: z.number().int().positive(),
  budget: z.number().positive(),
  effective_budget_paise: z.number().int().positive(),
  remaining_budget_paise: z.number().int(),
  prep_minutes: z.number().int().nonnegative(),
  travel_minutes: z.number().int().nonnegative(),
  distance_km: z.number().nonnegative(),
  eta_minutes: z.number().int().nonnegative(),
  applied_constraints: requestConstraintsSchema,
  violations: z.array(policyViolationSchema),
  eligible_for_preview: z.boolean(),
  pending_preview: z
    .object({
      confirmation_id: z.string().optional(),
      stage: approvalStageSchema,
      expires_at: z.string(),
      cart_version: z.number().int().nonnegative(),
      requires_extra_confirmation: z.boolean(),
      receipt: safetyReceiptSchema
    })
    .nullable()
});

export type CartView = z.infer<typeof cartViewSchema>;

export const orderEventViewSchema = z.object({
  sequence: z.number().int().positive(),
  status: orderStatusSchema,
  planned_at: z.string(),
  occurred_at: z.string(),
  note: z.string()
});

export type OrderEventView = z.infer<typeof orderEventViewSchema>;

export const orderItemViewSchema = z.object({
  dish_id: z.string(),
  name: z.string(),
  veg_type: vegTypeSchema,
  jain_friendly: z.boolean(),
  allergens: z.array(allergenSchema),
  quantity: z.number().int().positive(),
  unit_price_paise: z.number().int().nonnegative(),
  line_total_paise: z.number().int().nonnegative(),
  unit_price: z.number().nonnegative(),
  line_total: z.number().nonnegative()
});

export const orderViewSchema = z.object({
  order_id: z.string(),
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  status: orderStatusSchema,
  current_status: orderStatusSchema,
  items: z.array(orderItemViewSchema),
  subtotal_paise: z.number().int().nonnegative(),
  delivery_fee_paise: z.number().int().nonnegative(),
  taxes_paise: z.number().int().nonnegative(),
  total_paise: z.number().int().nonnegative(),
  total: z.number().nonnegative(),
  eta_minutes: z.number().int().nonnegative(),
  distance_km: z.number().nonnegative(),
  delivery_city: citySchema,
  delivery_address_label: z.string(),
  delivery_address_line: z.string(),
  can_cancel: z.boolean(),
  created_at: z.string(),
  ordered_at: z.string(),
  cancelled_at: z.string().nullable(),
  cancel_reason: z.string().nullable(),
  estimated_delivery_at: z.string(),
  status_timeline: z.array(orderEventViewSchema),
  simulated: z.boolean().default(true)
});

export type OrderView = z.infer<typeof orderViewSchema>;

// ---- MCP Tool Input Schemas (Zod v4 strictObject) ----

export const mcpSearchRestaurantsInputSchema = z.strictObject({
  query: z
    .string()
    .trim()
    .max(120)
    .optional()
    .describe("Dish keyword to search for, e.g. 'dosa' or 'chicken biryani'"),
  restaurant_name: z
    .string()
    .trim()
    .max(120)
    .optional()
    .describe("Optional restaurant name filter (literal match first)"),
  cuisine: cuisineSchema.optional().describe("Exact cuisine filter"),
  diet: dietSchema
    .optional()
    .describe("Optional stricter dietary filter (cannot weaken authenticated profile diet)"),
  exclude_allergens: z
    .array(rawAllergenInputSchema)
    .max(20)
    .optional()
    .describe("Additional allergens to exclude beyond profile"),
  city: citySchema.optional().describe("Must match the authenticated user's delivery city"),
  max_price: rupeesSchema.optional().describe("Maximum single-dish price in INR rupees"),
  max_total: rupeesSchema
    .optional()
    .describe("Maximum total price for `quantity` items in INR rupees"),
  max_total_exclusive: z
    .boolean()
    .optional()
    .describe("When true, require strictly less than max_total ('under 300')"),
  quantity: z
    .number()
    .int()
    .min(1)
    .max(MAX_ITEM_QUANTITY)
    .optional()
    .describe("Quantity used when evaluating max_total (default 1)"),
  min_rating: z.number().min(0).max(5).optional().describe("Minimum restaurant rating"),
  min_dish_rating: z.number().min(0).max(5).optional().describe("Minimum dish rating"),
  max_eta_minutes: z
    .number()
    .int()
    .min(1)
    .max(240)
    .optional()
    .describe("Maximum total ETA (prep + travel) in minutes"),
  min_spice: z.number().int().min(0).max(5).optional().describe("Minimum spice level (0-5)"),
  max_spice: z.number().int().min(0).max(5).optional().describe("Maximum spice level (0-5)"),
  limit: z
    .number()
    .int()
    .min(1)
    .max(25)
    .optional()
    .describe("Max restaurants to return (default 5)"),
  cursor: z.string().max(120).optional().describe("Opaque pagination cursor from previous call")
});

export type McpSearchRestaurantsInput = z.infer<typeof mcpSearchRestaurantsInputSchema>;

export const mcpGetMenuInputSchema = z.strictObject({
  restaurant_id: restaurantIdSchema.describe("Exact catalog restaurant ID (e.g. R001, R085)"),
  query: z.string().trim().max(120).optional().describe("Optional dish name search"),
  diet: dietSchema.optional().describe("Optional stricter diet filter"),
  exclude_allergens: z
    .array(rawAllergenInputSchema)
    .max(20)
    .optional()
    .describe("Additional allergens to exclude"),
  max_price: rupeesSchema.optional().describe("Maximum dish price in INR rupees"),
  max_eta_minutes: z.number().int().min(1).max(240).optional().describe("Maximum ETA in minutes"),
  min_spice: z.number().int().min(0).max(5).optional().describe("Minimum spice level (0-5)"),
  max_spice: z.number().int().min(0).max(5).optional().describe("Maximum spice level (0-5)"),
  include_ineligible: z
    .boolean()
    .optional()
    .describe("Include ineligible items tagged with blocked_reasons (default true)"),
  limit: z.number().int().min(1).max(50).optional().describe("Max dishes per page (default 25)"),
  cursor: z.string().max(120).optional().describe("Pagination cursor")
});

export type McpGetMenuInput = z.infer<typeof mcpGetMenuInputSchema>;

export const mcpAddToCartInputSchema = z.strictObject({
  dish_id: dishIdSchema.describe("Exact catalog dish ID (e.g. D0001, D2114)"),
  quantity: z
    .number()
    .int()
    .min(1)
    .max(MAX_ITEM_QUANTITY)
    .default(1)
    .describe("Quantity to add (1-50)"),
  max_total: rupeesSchema
    .optional()
    .describe("Optional stricter request budget ceiling in INR rupees"),
  max_total_exclusive: z
    .boolean()
    .optional()
    .describe("When true, total must be strictly less than max_total"),
  max_eta_minutes: z
    .number()
    .int()
    .min(1)
    .max(240)
    .optional()
    .describe("Optional request ETA ceiling in minutes"),
  diet: dietSchema.optional().describe("Optional stricter request diet"),
  exclude_allergens: z
    .array(rawAllergenInputSchema)
    .max(20)
    .optional()
    .describe("Additional allergens to exclude"),
  expected_cart_version: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe("Optimistic lock version"),
  idempotency_key: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .optional()
    .describe("Client idempotency key for safe retries")
});

export type McpAddToCartInput = z.infer<typeof mcpAddToCartInputSchema>;

export const mcpUpdateCartInputSchema = z.strictObject({
  action: z.enum(["SET_QUANTITY", "REMOVE", "SWAP", "CLEAR"]).describe("Cart mutation action"),
  dish_id: dishIdSchema
    .optional()
    .describe("Target dish ID (required for SET_QUANTITY, REMOVE, SWAP)"),
  quantity: z
    .number()
    .int()
    .min(1)
    .max(MAX_ITEM_QUANTITY)
    .optional()
    .describe("New absolute quantity (SET_QUANTITY or SWAP)"),
  replacement_dish_id: dishIdSchema.optional().describe("Replacement dish ID (required for SWAP)"),
  max_total: rupeesSchema
    .optional()
    .describe("Optional stricter request budget ceiling in INR rupees"),
  max_total_exclusive: z
    .boolean()
    .optional()
    .describe("When true, total must be strictly less than max_total"),
  max_eta_minutes: z
    .number()
    .int()
    .min(1)
    .max(240)
    .optional()
    .describe("Optional request ETA ceiling in minutes"),
  expected_cart_version: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe("Optimistic lock version"),
  idempotency_key: z.string().trim().min(1).max(120).optional().describe("Client idempotency key")
});

export type McpUpdateCartInput = z.infer<typeof mcpUpdateCartInputSchema>;

export const mcpViewCartInputSchema = z.strictObject({});

export const mcpPreviewOrderInputSchema = z.strictObject({
  max_total: rupeesSchema
    .optional()
    .describe("Optional stricter request budget ceiling in INR rupees"),
  max_total_exclusive: z
    .boolean()
    .optional()
    .describe("When true, require strictly less than max_total"),
  max_eta_minutes: z
    .number()
    .int()
    .min(1)
    .max(240)
    .optional()
    .describe("Optional request ETA ceiling in minutes"),
  prior_confirmation_id: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe("Stage-1 confirmation ID when stepping up a high-spend (>₹2,000) order"),
  acknowledge_high_spend: z
    .boolean()
    .optional()
    .describe("Must be true on stage-2 high-spend (>₹2,000) confirmation after user sees total"),
  expected_cart_version: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe("Optimistic lock cart version")
});

export type McpPreviewOrderInput = z.infer<typeof mcpPreviewOrderInputSchema>;

export const mcpPlaceOrderInputSchema = z.strictObject({
  confirmation_id: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .describe("Server-issued confirmation_id from preview_order"),
  idempotency_key: z.string().trim().min(1).max(120).optional().describe("Client idempotency key")
});

export type McpPlaceOrderInput = z.infer<typeof mcpPlaceOrderInputSchema>;

export const mcpTrackOrderInputSchema = z.strictObject({
  order_id: z.string().trim().min(1).max(120).describe("Owned order ID returned by place_order")
});

export type McpTrackOrderInput = z.infer<typeof mcpTrackOrderInputSchema>;

export const mcpCancelOrderInputSchema = z.strictObject({
  order_id: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .describe("Owned order ID to cancel (allowed in PLACED or ACCEPTED)"),
  reason: z.string().trim().max(240).optional().describe("Optional cancellation reason")
});

export type McpCancelOrderInput = z.infer<typeof mcpCancelOrderInputSchema>;

// ---- Chat & Streaming Event schemas ----

export const chatRequestSchema = z.strictObject({
  conversation_id: z.uuid().optional(),
  message_id: z.string().trim().min(1).max(120),
  text: z.string().trim().min(1).max(2000),
  ui_action: z
    .enum([
      "CONFIRM_PREVIEW",
      "CONFIRM_HIGH_SPEND",
      "CANCEL_PREVIEW",
      "CONFIRM_CANCEL_ORDER",
      "DECLINE_CANCEL_ORDER"
    ])
    .optional(),
  ui_confirmation_id: z.string().trim().max(200).optional(),
  ui_order_id: z.string().trim().max(120).optional()
});

export type ChatRequest = z.infer<typeof chatRequestSchema>;

export type ChatStreamEvent =
  | {
      type: "turn.started";
      conversation_id: string;
      message_id: string;
      state: string;
      trace_id: string;
    }
  | { type: "tool.started"; trace_id: string; tool: string; summary: string }
  | {
      type: "tool.completed";
      trace_id: string;
      tool: string;
      summary: string;
      sanitized_result: unknown;
      duration_ms: number;
    }
  | {
      type: "tool.blocked";
      trace_id: string;
      tool: string;
      reason_code: string;
      user_message: string;
      details?: Record<string, unknown>;
    }
  | { type: "candidates.ready"; restaurants: RestaurantSummary[]; notice?: string }
  | { type: "cart.updated"; cart_snapshot: CartView }
  | {
      type: "preview.ready";
      public_receipt: SafetyReceipt;
      confirmation_id?: string;
      expires_at: string;
      cart_version: number;
      approval_stage: string;
      requires_extra_confirmation: boolean;
    }
  | { type: "assistant.delta"; text: string }
  | { type: "order.updated"; order_snapshot: OrderView }
  | { type: "error"; code: string; message: string }
  | {
      type: "turn.completed";
      conversation_id: string;
      state: string;
      duration_ms: number;
      usage?: { input_tokens?: number; output_tokens?: number; total_tokens?: number };
    };

export const restAddToCartSchema = mcpAddToCartInputSchema;
export const restUpdateCartItemSchema = z.strictObject({
  quantity: z.number().int().min(1).max(MAX_ITEM_QUANTITY),
  expected_cart_version: z.number().int().nonnegative().optional(),
  idempotency_key: z.string().trim().min(1).max(120).optional()
});
export const restPreviewOrderSchema = mcpPreviewOrderInputSchema;
export const restPlaceOrderSchema = mcpPlaceOrderInputSchema;
export const restCancelOrderSchema = z.strictObject({
  reason: z.string().trim().max(240).optional()
});
