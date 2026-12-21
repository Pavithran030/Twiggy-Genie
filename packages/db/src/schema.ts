import {
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import type { RequestConstraints } from "@twiggy/contracts";

export const users = pgTable("users", {
  id: uuid("id").defaultRandom().primaryKey(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash"),
  isEvalUser: boolean("is_eval_user").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
});

export const profiles = pgTable(
  "profiles",
  {
    userId: uuid("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    diet: text("diet").notNull(),
    allergens: text("allergens")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    defaultBudgetPaise: integer("default_budget_paise").notNull().default(50000),
    memoryOptIn: boolean("memory_opt_in").notNull().default(true),
    version: integer("version").notNull().default(1),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
  },
  (t) => [
    check("profiles_diet_check", sql`${t.diet} IN ('veg','jain','eggetarian','nonveg')`),
    check("profiles_budget_check", sql`${t.defaultBudgetPaise} > 0`),
    check("profiles_version_check", sql`${t.version} >= 1`)
  ]
);

export const addresses = pgTable(
  "addresses",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    city: text("city").notNull(),
    addressLine: text("address_line").notNull(),
    lat: doublePrecision("lat").notNull(),
    lng: doublePrecision("lng").notNull(),
    isDefault: boolean("is_default").notNull().default(false),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
  },
  (t) => [
    check(
      "addresses_city_check",
      sql`${t.city} IN ('Bengaluru','Mumbai','Delhi','Hyderabad','Chennai','Pune')`
    ),
    check("addresses_lat_check", sql`${t.lat} BETWEEN -90 AND 90`),
    check("addresses_lng_check", sql`${t.lng} BETWEEN -180 AND 180`),
    check("addresses_version_check", sql`${t.version} >= 1`),
    index("addresses_user_idx").on(t.userId),
    uniqueIndex("addresses_one_default_per_user")
      .on(t.userId)
      .where(sql`${t.isDefault} = true`)
  ]
);

export const accessTokens = pgTable(
  "access_tokens",
  {
    tokenHash: text("token_hash").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    label: text("label"),
    scopes: text("scopes")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (t) => [
    check("access_tokens_kind_check", sql`${t.kind} IN ('session','mcp','eval')`),
    index("access_tokens_user_idx").on(t.userId),
    index("access_tokens_expires_idx").on(t.expiresAt)
  ]
);

export const seedMetadata = pgTable("seed_metadata", {
  key: text("key").primaryKey(),
  sha256: text("sha256").notNull(),
  catalogVersion: text("catalog_version").notNull(),
  restaurantCount: integer("restaurant_count").notNull(),
  dishCount: integer("dish_count").notNull(),
  importedAt: timestamp("imported_at", { withTimezone: true }).notNull().defaultNow()
});

export const restaurants = pgTable(
  "restaurants",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    normalizedName: text("normalized_name").notNull(),
    city: text("city").notNull(),
    cuisine: text("cuisine").notNull(),
    // SECURITY: never return this field from any public API, MCP tool, or LLM prompt
    rawDescriptionRestricted: text("raw_description_restricted").notNull(),
    safeDescription: text("safe_description").notNull(),
    lat: doublePrecision("lat").notNull(),
    lng: doublePrecision("lng").notNull(),
    rating: doublePrecision("rating").notNull(),
    openHours: text("open_hours").notNull(),
    isOpen: boolean("is_open").notNull(),
    priceBand: integer("price_band").notNull(),
    catalogVersion: text("catalog_version").notNull()
  },
  (t) => [
    check("restaurants_id_format", sql`${t.id} ~ '^R[0-9]{3}$'`),
    check(
      "restaurants_city_check",
      sql`${t.city} IN ('Bengaluru','Mumbai','Delhi','Hyderabad','Chennai','Pune')`
    ),
    check("restaurants_rating_check", sql`${t.rating} BETWEEN 0 AND 5`),
    check("restaurants_price_band_check", sql`${t.priceBand} BETWEEN 1 AND 4`),
    index("restaurants_city_open_cuisine_idx").on(t.city, t.isOpen, t.cuisine),
    index("restaurants_normalized_name_idx").on(t.normalizedName)
  ]
);

export const dishes = pgTable(
  "dishes",
  {
    id: text("id").primaryKey(),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    normalizedName: text("normalized_name").notNull(),
    vegType: text("veg_type").notNull(),
    jainFriendly: boolean("jain_friendly").notNull(),
    spiceLevel: integer("spice_level").notNull(),
    allergens: text("allergens")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    pricePaise: integer("price_paise").notNull(),
    prepMinutes: integer("prep_minutes").notNull(),
    rating: doublePrecision("rating").notNull(),
    catalogVersion: text("catalog_version").notNull()
  },
  (t) => [
    check("dishes_id_format", sql`${t.id} ~ '^D[0-9]{4}$'`),
    check("dishes_veg_type_check", sql`${t.vegType} IN ('veg','egg','nonveg')`),
    check("dishes_spice_check", sql`${t.spiceLevel} BETWEEN 0 AND 5`),
    check("dishes_price_check", sql`${t.pricePaise} >= 0`),
    check("dishes_prep_check", sql`${t.prepMinutes} >= 0`),
    check("dishes_rating_check", sql`${t.rating} BETWEEN 0 AND 5`),
    index("dishes_restaurant_veg_price_idx").on(t.restaurantId, t.vegType, t.pricePaise),
    index("dishes_allergens_gin_idx").using("gin", t.allergens),
    index("dishes_normalized_name_idx").on(t.normalizedName)
  ]
);

export const carts = pgTable(
  "carts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    restaurantId: text("restaurant_id").references(() => restaurants.id),
    addressId: uuid("address_id").references(() => addresses.id),
    version: integer("version").notNull().default(0),
    status: text("status").notNull().default("ACTIVE"),
    constraintSnapshot: jsonb("constraint_snapshot")
      .$type<Partial<RequestConstraints>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
  },
  (t) => [
    check("carts_status_check", sql`${t.status} IN ('ACTIVE','CHECKED_OUT')`),
    check("carts_version_check", sql`${t.version} >= 0`),
    index("carts_user_idx").on(t.userId),
    uniqueIndex("carts_one_active_per_user")
      .on(t.userId)
      .where(sql`${t.status} = 'ACTIVE'`)
  ]
);

export const cartItems = pgTable(
  "cart_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    cartId: uuid("cart_id")
      .notNull()
      .references(() => carts.id, { onDelete: "cascade" }),
    dishId: text("dish_id")
      .notNull()
      .references(() => dishes.id),
    quantity: integer("quantity").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
  },
  (t) => [
    check("cart_items_quantity_check", sql`${t.quantity} BETWEEN 1 AND 50`),
    unique("cart_items_cart_dish_unique").on(t.cartId, t.dishId),
    index("cart_items_cart_idx").on(t.cartId)
  ]
);

export const checkoutPreviews = pgTable(
  "checkout_previews",
  {
    confirmationHash: text("confirmation_hash").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    cartId: uuid("cart_id")
      .notNull()
      .references(() => carts.id, { onDelete: "cascade" }),
    cartVersion: integer("cart_version").notNull(),
    profileVersion: integer("profile_version").notNull(),
    addressVersion: integer("address_version").notNull(),
    catalogVersion: text("catalog_version").notNull(),
    snapshotHash: text("snapshot_hash").notNull(),
    snapshotJson: jsonb("snapshot_json").$type<Record<string, unknown>>().notNull(),
    receiptJson: jsonb("receipt_json").$type<Record<string, unknown>>().notNull(),
    stage: text("stage").notNull(),
    priorConfirmationHash: text("prior_confirmation_hash"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    invalidatedAt: timestamp("invalidated_at", { withTimezone: true }),
    orderId: uuid("order_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (t) => [
    check(
      "checkout_previews_stage_check",
      sql`${t.stage} IN ('NORMAL','HIGH_SPEND_REVIEW','HIGH_SPEND_APPROVED')`
    ),
    index("checkout_previews_user_cart_idx").on(t.userId, t.cartId),
    index("checkout_previews_expires_idx").on(t.expiresAt)
  ]
);

export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    operation: text("operation").notNull(),
    key: text("key").notNull(),
    requestHash: text("request_hash").notNull(),
    responseJson: jsonb("response_json").$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (t) => [unique("idempotency_user_op_key_unique").on(t.userId, t.operation, t.key)]
);

export const orders = pgTable(
  "orders",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id),
    restaurantName: text("restaurant_name").notNull(),
    sourceCartId: uuid("source_cart_id")
      .notNull()
      .unique()
      .references(() => carts.id),
    confirmationRef: text("confirmation_ref").notNull().unique(),
    deliveryCity: text("delivery_city").notNull(),
    deliveryAddressLabel: text("delivery_address_label").notNull(),
    deliveryAddressLine: text("delivery_address_line").notNull(),
    deliveryLat: doublePrecision("delivery_lat").notNull(),
    deliveryLng: doublePrecision("delivery_lng").notNull(),
    subtotalPaise: integer("subtotal_paise").notNull(),
    deliveryFeePaise: integer("delivery_fee_paise").notNull().default(0),
    taxesPaise: integer("taxes_paise").notNull().default(0),
    totalPaise: integer("total_paise").notNull(),
    etaMinutes: integer("eta_minutes").notNull(),
    distanceKm: doublePrecision("distance_km").notNull(),
    status: text("status").notNull().default("PLACED"),
    nextTransitionAt: timestamp("next_transition_at", { withTimezone: true }),
    cancelReason: text("cancel_reason"),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
  },
  (t) => [
    check(
      "orders_status_check",
      sql`${t.status} IN ('PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED','CANCELLED')`
    ),
    check("orders_total_check", sql`${t.totalPaise} >= 0`),
    index("orders_user_created_idx").on(t.userId, t.createdAt),
    index("orders_status_next_transition_idx").on(t.status, t.nextTransitionAt)
  ]
);

export const orderItems = pgTable(
  "order_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    dishId: text("dish_id").notNull(),
    name: text("name").notNull(),
    vegType: text("veg_type").notNull(),
    jainFriendly: boolean("jain_friendly").notNull(),
    allergens: text("allergens")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    quantity: integer("quantity").notNull(),
    unitPricePaise: integer("unit_price_paise").notNull(),
    lineTotalPaise: integer("line_total_paise").notNull()
  },
  (t) => [
    check("order_items_qty_check", sql`${t.quantity} > 0`),
    index("order_items_order_idx").on(t.orderId)
  ]
);

export const orderEvents = pgTable(
  "order_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    sequence: integer("sequence").notNull(),
    status: text("status").notNull(),
    plannedAt: timestamp("planned_at", { withTimezone: true }).notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
    note: text("note").notNull().default("")
  },
  (t) => [
    check(
      "order_events_status_check",
      sql`${t.status} IN ('PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED','CANCELLED')`
    ),
    unique("order_events_order_seq_unique").on(t.orderId, t.sequence),
    index("order_events_order_idx").on(t.orderId)
  ]
);

export const conversations = pgTable(
  "conversations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull().default("New meal request"),
    state: text("state").notNull().default("UNDERSTAND"),
    lastCartId: uuid("last_cart_id"),
    lastCandidateIds: text("last_candidate_ids")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    lastRestaurantId: text("last_restaurant_id"),
    pendingClarification: text("pending_clarification"),
    pendingConfirmationHash: text("pending_confirmation_hash"),
    pendingConfirmationEncrypted: text("pending_confirmation_encrypted"),
    pendingCancelOrderId: uuid("pending_cancel_order_id"),
    pendingConstraints: jsonb("pending_constraints")
      .$type<Partial<RequestConstraints>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
  },
  (t) => [index("conversations_user_updated_idx").on(t.userId, t.updatedAt)]
);

export const messages = pgTable(
  "messages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    clientMessageId: text("client_message_id").notNull(),
    role: text("role").notNull(),
    content: text("content").notNull(),
    metadataJson: jsonb("metadata_json")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (t) => [
    check("messages_role_check", sql`${t.role} IN ('user','assistant','system')`),
    unique("messages_conv_client_id_unique").on(t.conversationId, t.clientMessageId),
    index("messages_conv_created_idx").on(t.conversationId, t.createdAt)
  ]
);

export const policyEvents = pgTable(
  "policy_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    traceId: text("trace_id").notNull(),
    userPseudonym: text("user_pseudonym").notNull(),
    surface: text("surface").notNull(),
    action: text("action").notNull(),
    decision: text("decision").notNull(),
    reasonCode: text("reason_code"),
    detailJson: jsonb("detail_json")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (t) => [
    check("policy_events_decision_check", sql`${t.decision} IN ('allow','block','error')`),
    index("policy_events_created_idx").on(t.createdAt),
    index("policy_events_trace_idx").on(t.traceId)
  ]
);

export const userPreferences = pgTable("user_preferences", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  favoriteCuisines: text("favorite_cuisines")
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  favoriteRestaurantIds: text("favorite_restaurant_ids")
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  typicalBudgetPaise: integer("typical_budget_paise"),
  orderCount: integer("order_count").notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
});
