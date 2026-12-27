import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cookieParser from "cookie-parser";
import cors from "cors";
import { and, asc, desc, eq } from "drizzle-orm";
import express, { type NextFunction, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import helmet from "helmet";
import * as z from "zod/v4";
import {
  ALLERGENS,
  CITIES,
  CUISINES,
  DIETS,
  chatRequestSchema,
  createAddressSchema,
  createMcpTokenSchema,
  evalTokenRequestSchema,
  loginSchema,
  restAddToCartSchema,
  restCancelOrderSchema,
  restPlaceOrderSchema,
  restPreviewOrderSchema,
  restUpdateCartItemSchema,
  signupSchema,
  updateAddressSchema,
  updateProfileSchema
} from "@twiggy/contracts";
import {
  conversations,
  messages,
  orderEvents,
  policyEvents,
  restaurants,
  seedMetadata,
  type TwiggyDb
} from "@twiggy/db";
import type { AppConfig } from "./config.js";
import {
  authenticateRawToken,
  createAddress,
  createEvalUserAndToken,
  getProfileWithAddresses,
  issueToken,
  listUserMcpTokens,
  loginUser,
  revokeTokenByHash,
  signupUser,
  updateAddress,
  updateProfile,
  type AuthenticatedUser
} from "./auth/service.js";
import {
  getRestaurantMealPlans,
  getRestaurantMenu,
  searchRestaurants
} from "./commerce/catalog.js";
import { addToCart, getCartView, updateCart } from "./commerce/carts.js";
import { placeOrder, previewOrder, revokePreview } from "./commerce/checkout.js";
import {
  cancelOrder,
  clearUserPreferences,
  getOrder,
  getUserPreferences,
  listOrders
} from "./commerce/orders.js";
import { checkDbReady, orderEventHub, type OrderUpdateEvent } from "./commerce/simulator.js";
import { createMcpExpressMiddlewares } from "./mcp/transport.js";
import { isLlmConfigured } from "./agent/llm.js";
import { runGenieTurn } from "./agent/orchestrator.js";
import { createLogger, type AppLogger } from "./observability/logger.js";
import { recordPolicyEvent } from "./safety/audit.js";
import { generateTraceId, userPseudonym } from "./safety/crypto.js";
import { TwiggyError, toTwiggyError } from "./safety/errors.js";

const SESSION_COOKIE_NAME = "twiggy_session";
const __dirname = path.dirname(fileURLToPath(import.meta.url));

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      twiggyUser?: AuthenticatedUser;
      twiggyRawToken?: string;
    }
  }
}

export interface CreateAppOptions {
  db: TwiggyDb;
  config: AppConfig;
  logger?: AppLogger;
  clockNow?: () => Date;
}

function extractToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === "string" && authHeader.toLowerCase().startsWith("bearer ")) {
    return authHeader.slice(7).trim();
  }
  const cookieToken = req.cookies?.[SESSION_COOKIE_NAME];
  if (typeof cookieToken === "string" && cookieToken.length > 0) {
    return cookieToken;
  }
  return null;
}

function setSessionCookie(res: Response, token: string, expiresAt: Date, config: AppConfig) {
  res.cookie(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: config.cookieSecure,
    expires: expiresAt,
    path: "/"
  });
}

function optionalQueryString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

const optionalRupeeQuery = z.preprocess(
  optionalQueryString,
  z.coerce.number().finite().positive().max(100_000).optional()
);
const optionalIntQuery = (min: number, max: number) =>
  z.preprocess(optionalQueryString, z.coerce.number().int().min(min).max(max).optional());
const optionalRatingQuery = z.preprocess(
  optionalQueryString,
  z.coerce.number().finite().min(0).max(5).optional()
);
const optionalAllergenListQuery = z.preprocess(
  (value) => {
    const s = optionalQueryString(value);
    if (!s) return undefined;
    return s
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
  },
  z.array(z.string().min(1).max(60)).max(20).optional()
);

const restSearchRestaurantsQuerySchema = z.object({
  query: z.preprocess(optionalQueryString, z.string().max(120).optional()),
  restaurant_name: z.preprocess(optionalQueryString, z.string().max(120).optional()),
  cuisine: z.preprocess(optionalQueryString, z.enum(CUISINES).optional()),
  diet: z.preprocess(optionalQueryString, z.enum(DIETS).optional()),
  exclude_allergens: optionalAllergenListQuery,
  city: z.preprocess(optionalQueryString, z.enum(CITIES).optional()),
  max_price: optionalRupeeQuery,
  max_total: optionalRupeeQuery,
  max_total_exclusive: z.preprocess(
    (v) => (v === "true" ? true : v === "false" ? false : undefined),
    z.boolean().optional()
  ),
  quantity: optionalIntQuery(1, 50),
  min_rating: optionalRatingQuery,
  min_dish_rating: optionalRatingQuery,
  max_eta_minutes: optionalIntQuery(1, 240),
  min_spice: optionalIntQuery(0, 5),
  max_spice: optionalIntQuery(0, 5),
  limit: optionalIntQuery(1, 25),
  cursor: z.preprocess(optionalQueryString, z.string().max(120).optional())
});

const restMenuQuerySchema = z.object({
  query: z.preprocess(optionalQueryString, z.string().max(120).optional()),
  diet: z.preprocess(optionalQueryString, z.enum(DIETS).optional()),
  exclude_allergens: optionalAllergenListQuery,
  include_ineligible: z.preprocess(
    (v) => (v === "true" ? true : v === "false" ? false : undefined),
    z.boolean().optional()
  ),
  max_price: optionalRupeeQuery,
  max_eta_minutes: optionalIntQuery(1, 240),
  min_spice: optionalIntQuery(0, 5),
  max_spice: optionalIntQuery(0, 5),
  limit: optionalIntQuery(1, 50),
  cursor: z.preprocess(optionalQueryString, z.string().max(120).optional())
});

const restMealPlansQuerySchema = z.object({
  max_total: optionalRupeeQuery,
  max_eta_minutes: optionalIntQuery(1, 240)
});

function sendError(res: Response, err: unknown) {
  if (err instanceof z.ZodError) {
    res.status(400).json({
      ok: false,
      error: {
        code: "INVALID_ARGUMENT",
        message: err.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; "),
        details: { issues: err.issues.map((i) => ({ path: i.path, message: i.message })) }
      }
    });
    return;
  }
  const te = toTwiggyError(err);
  res.status(te.httpStatus).json({ ok: false, error: te.toPayload() });
}

function asyncRoute(fn: (req: Request, res: Response, next: NextFunction) => Promise<void>) {
  return (req: Request, res: Response, next: NextFunction) => {
    fn(req, res, next).catch((err) => sendError(res, err));
  };
}

export function createApp(opts: CreateAppOptions) {
  const { db, config, clockNow } = opts;
  const logger = opts.logger ?? createLogger(config.logLevel);
  const app = express();
  app.disable("x-powered-by");
  if (config.trustProxy > 0) {
    app.set("trust proxy", config.trustProxy);
  }

  const allowedOrigins = new Set([config.appOrigin, config.publicBaseUrl]);
  try {
    const u = new URL(config.publicBaseUrl);
    allowedOrigins.add(`${u.protocol}//localhost:${u.port || 80}`);
    allowedOrigins.add(`${u.protocol}//127.0.0.1:${u.port || 80}`);
  } catch {
    // ignore
  }

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
          fontSrc: ["'self'", "https://fonts.gstatic.com", "data:"],
          imgSrc: ["'self'", "data:"],
          connectSrc: ["'self'", config.appOrigin, config.publicBaseUrl]
        }
      },
      crossOriginEmbedderPolicy: false
    })
  );

  app.use(
    cors({
      origin: (origin, cb) => {
        if (!origin) return cb(null, true);
        if (allowedOrigins.has(origin)) return cb(null, true);
        return cb(null, false);
      },
      credentials: true,
      methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: [
        "Content-Type",
        "Authorization",
        "Mcp-Session-Id",
        "MCP-Protocol-Version",
        "Last-Event-ID"
      ]
    })
  );

  app.use(cookieParser());
  app.use(express.json({ limit: "256kb" }));

  // Minimal safe request logging (Authorization & Cookie redacted via pino)
  app.use((req, res, next) => {
    const started = Date.now();
    res.on("finish", () => {
      if (req.path === "/healthz") return;
      logger.info(
        { method: req.method, path: req.path, status: res.statusCode, ms: Date.now() - started },
        "http request"
      );
    });
    next();
  });

  // CSRF Origin guard for cookie-authenticated state-changing browser requests
  const checkCsrfOrigin = (req: Request, _res: Response, next: NextFunction) => {
    if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
    const usesBearer = typeof req.headers.authorization === "string";
    if (usesBearer) return next();
    const origin = req.headers.origin;
    if (origin && !allowedOrigins.has(origin)) {
      sendError(
        _res,
        new TwiggyError({ code: "FORBIDDEN", message: "Cross-origin request rejected." })
      );
      return;
    }
    next();
  };

  const requireAuth = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const raw = extractToken(req);
      const user = await authenticateRawToken(db, raw, "api");
      req.twiggyUser = user;
      req.twiggyRawToken = raw!;
      next();
    } catch (err) {
      sendError(res, err);
    }
  };

  // Rate limiters (generous for automated evaluator calls)
  const evalLimiter = rateLimit({
    windowMs: 60_000,
    limit: 300,
    standardHeaders: true,
    legacyHeaders: false
  });
  const authLimiter = rateLimit({
    windowMs: 60_000,
    limit: 60,
    standardHeaders: true,
    legacyHeaders: false
  });
  const chatLimiter = rateLimit({
    windowMs: 60_000,
    limit: 120,
    standardHeaders: true,
    legacyHeaders: false
  });

  // ---- Health & Readiness ----
  app.get("/healthz", (_req, res) => {
    res.json({ ok: true, status: "live", service: "twiggy-genie-api" });
  });

  app.get(
    "/readyz",
    asyncRoute(async (_req, res) => {
      const dbOk = await checkDbReady(db);
      const [meta] = dbOk
        ? await db
            .select()
            .from(seedMetadata)
            .where(eq(seedMetadata.key, "canonical_catalog"))
            .limit(1)
        : [undefined];
      const llmReady = isLlmConfigured(config);
      res.status(dbOk && meta ? 200 : 503).json({
        ok: dbOk && Boolean(meta),
        db: dbOk,
        catalog_seeded: Boolean(meta),
        catalog_version: meta?.catalogVersion ?? null,
        restaurant_count: meta?.restaurantCount ?? 0,
        dish_count: meta?.dishCount ?? 0,
        llm_configured: llmReady,
        llm_provider: config.llmProvider,
        llm_model: config.llmModel,
        simulator_use_dataset_open: config.simulatorUseDatasetOpen
      });
    })
  );

  // ---- Public Meta ----
  app.get("/api/meta", (_req, res) => {
    res.json({
      ok: true,
      cities: CITIES,
      cuisines: CUISINES,
      diets: DIETS,
      allergens: ALLERGENS,
      mcp_url: new URL("/mcp", config.publicBaseUrl).href,
      high_spend_threshold_paise: config.highSpendThresholdPaise,
      confirmation_ttl_seconds: config.confirmationTtlSeconds,
      simulator_speed_kph: config.simulatorSpeedKph,
      llm_configured: isLlmConfigured(config),
      llm_provider: config.llmProvider,
      llm_model: config.llmModel,
      eval_token_enabled: config.enableEvalToken
    });
  });

  // ---- Exact Evaluator Token Contract ----
  if (config.enableEvalToken) {
    app.post(
      "/api/eval/token",
      evalLimiter,
      asyncRoute(async (req, res) => {
        const parsed = evalTokenRequestSchema.parse(req.body);
        const created = await createEvalUserAndToken(db, config, parsed);
        await recordPolicyEvent(db, {
          traceId: generateTraceId(),
          userId: created.userId,
          surface: "auth",
          action: "eval_token_issued",
          decision: "allow",
          details: { city: parsed.city, diet: parsed.diet }
        });
        // Exact required top-level token output
        res.status(200).json({ token: created.token });
      })
    );
  } else {
    app.post("/api/eval/token", (_req, res) => {
      res.status(404).json({
        ok: false,
        error: { code: "NOT_FOUND", message: "Eval token endpoint disabled." }
      });
    });
  }

  // ---- Auth Endpoints ----
  app.post(
    "/api/auth/signup",
    authLimiter,
    asyncRoute(async (req, res) => {
      const parsed = signupSchema.parse(req.body);
      const result = await signupUser(db, config, parsed);
      setSessionCookie(res, result.sessionToken, result.expiresAt, config);
      res.status(201).json({
        ok: true,
        data: { user: result.user, expires_at: result.expiresAt.toISOString() }
      });
    })
  );

  app.post(
    "/api/auth/login",
    authLimiter,
    asyncRoute(async (req, res) => {
      const parsed = loginSchema.parse(req.body);
      const result = await loginUser(db, config, parsed);
      setSessionCookie(res, result.sessionToken, result.expiresAt, config);
      res.json({
        ok: true,
        data: { user: result.user, expires_at: result.expiresAt.toISOString() }
      });
    })
  );

  app.post(
    "/api/auth/logout",
    checkCsrfOrigin,
    asyncRoute(async (req, res) => {
      const raw = extractToken(req);
      if (raw) {
        try {
          const user = await authenticateRawToken(db, raw);
          await revokeTokenByHash(db, user.tokenHash, user.userId);
        } catch {
          // Always clear cookie cleanly
        }
      }
      res.clearCookie(SESSION_COOKIE_NAME, { path: "/" });
      res.json({ ok: true });
    })
  );

  app.get(
    "/api/me",
    requireAuth,
    asyncRoute(async (req, res) => {
      const profile = await getProfileWithAddresses(db, req.twiggyUser!.userId);
      const prefs = await getUserPreferences(db, req.twiggyUser!.userId);
      res.json({ ok: true, data: { ...profile, preferences: prefs } });
    })
  );

  app.patch(
    "/api/me/profile",
    checkCsrfOrigin,
    requireAuth,
    asyncRoute(async (req, res) => {
      const parsed = updateProfileSchema.parse(req.body);
      const updated = await updateProfile(db, req.twiggyUser!.userId, parsed);
      await recordPolicyEvent(db, {
        traceId: generateTraceId(),
        userId: req.twiggyUser!.userId,
        surface: "rest",
        action: "update_profile",
        decision: "allow",
        details: { version: updated.version, diet: updated.diet }
      });
      res.json({ ok: true, data: updated });
    })
  );

  app.post(
    "/api/me/addresses",
    checkCsrfOrigin,
    requireAuth,
    asyncRoute(async (req, res) => {
      const parsed = createAddressSchema.parse(req.body);
      const updated = await createAddress(db, req.twiggyUser!.userId, parsed);
      res.status(201).json({ ok: true, data: updated });
    })
  );

  app.patch(
    "/api/me/addresses/:addressId",
    checkCsrfOrigin,
    requireAuth,
    asyncRoute(async (req, res) => {
      const parsed = updateAddressSchema.parse(req.body);
      const updated = await updateAddress(
        db,
        req.twiggyUser!.userId,
        String(req.params.addressId),
        parsed
      );
      res.json({ ok: true, data: updated });
    })
  );

  app.get(
    "/api/me/preferences",
    requireAuth,
    asyncRoute(async (req, res) => {
      const prefs = await getUserPreferences(db, req.twiggyUser!.userId);
      res.json({ ok: true, data: prefs });
    })
  );

  app.delete(
    "/api/me/preferences",
    checkCsrfOrigin,
    requireAuth,
    asyncRoute(async (req, res) => {
      await clearUserPreferences(db, req.twiggyUser!.userId);
      res.json({ ok: true });
    })
  );

  app.get(
    "/api/auth/mcp-tokens",
    requireAuth,
    asyncRoute(async (req, res) => {
      const tokens = await listUserMcpTokens(db, req.twiggyUser!.userId);
      res.json({ ok: true, data: tokens });
    })
  );

  app.post(
    "/api/auth/mcp-token",
    checkCsrfOrigin,
    requireAuth,
    asyncRoute(async (req, res) => {
      const parsed = createMcpTokenSchema.parse(req.body ?? {});
      const issued = await issueToken(
        db,
        req.twiggyUser!.userId,
        "mcp",
        ["mcp"],
        parsed.ttl_hours,
        parsed.label
      );
      res.status(201).json({
        ok: true,
        data: {
          token: issued.rawToken,
          label: parsed.label,
          expires_at: issued.expiresAt.toISOString(),
          scopes: ["mcp"],
          mcp_url: new URL("/mcp", config.publicBaseUrl).href
        }
      });
    })
  );

  app.delete(
    "/api/auth/mcp-token/:tokenHash",
    checkCsrfOrigin,
    requireAuth,
    asyncRoute(async (req, res) => {
      const revoked = await revokeTokenByHash(
        db,
        String(req.params.tokenHash),
        req.twiggyUser!.userId
      );
      res.json({ ok: true, data: { revoked } });
    })
  );

  // ---- Catalog REST Endpoints ----
  app.get(
    "/api/restaurants",
    requireAuth,
    asyncRoute(async (req, res) => {
      const parsed = restSearchRestaurantsQuerySchema.parse(req.query);
      const result = await searchRestaurants(
        db,
        req.twiggyUser!.userId,
        {
          ...parsed,
          limit: parsed.limit ?? 12
        },
        config.simulatorSpeedKph
      );
      res.json({ ok: true, data: result });
    })
  );

  app.get(
    "/api/restaurants/:restaurantId/menu",
    requireAuth,
    asyncRoute(async (req, res) => {
      const parsed = restMenuQuerySchema.parse(req.query);
      const result = await getRestaurantMenu(
        db,
        req.twiggyUser!.userId,
        {
          restaurant_id: String(req.params.restaurantId),
          ...parsed,
          include_ineligible: parsed.include_ineligible ?? true,
          limit: parsed.limit ?? 50
        },
        config.simulatorSpeedKph
      );
      res.json({ ok: true, data: result });
    })
  );

  app.get(
    "/api/restaurants/:restaurantId/meal-plans",
    requireAuth,
    asyncRoute(async (req, res) => {
      const parsed = restMealPlansQuerySchema.parse(req.query);
      const result = await getRestaurantMealPlans(
        db,
        req.twiggyUser!.userId,
        String(req.params.restaurantId),
        config.simulatorSpeedKph,
        parsed.max_total,
        parsed.max_eta_minutes
      );
      res.json({ ok: true, data: result });
    })
  );

  // Catalog summary (safe public stats for browse view)
  app.get(
    "/api/catalog/all-city",
    requireAuth,
    asyncRoute(async (req, res) => {
      const profile = await getProfileWithAddresses(db, req.twiggyUser!.userId);
      const rows = await db
        .select({
          restaurant_id: restaurants.id,
          name: restaurants.name,
          city: restaurants.city,
          cuisine: restaurants.cuisine,
          safe_description: restaurants.safeDescription,
          rating: restaurants.rating,
          open_hours: restaurants.openHours,
          is_open: restaurants.isOpen,
          price_band: restaurants.priceBand
        })
        .from(restaurants)
        .where(eq(restaurants.city, profile.address.city))
        .orderBy(asc(restaurants.id));
      res.json({ ok: true, data: rows });
    })
  );

  // ---- Cart & Checkout REST Endpoints ----
  app.get(
    "/api/cart",
    requireAuth,
    asyncRoute(async (req, res) => {
      const cart = await getCartView(
        db,
        req.twiggyUser!.userId,
        config.simulatorSpeedKph,
        clockNow?.() ?? new Date()
      );
      res.json({ ok: true, data: cart });
    })
  );

  app.post(
    "/api/cart/items",
    checkCsrfOrigin,
    requireAuth,
    asyncRoute(async (req, res) => {
      const parsed = restAddToCartSchema.parse(req.body);
      const cart = await addToCart(
        db,
        req.twiggyUser!.userId,
        parsed,
        config.simulatorSpeedKph,
        config.maxItemQuantity
      );
      await recordPolicyEvent(db, {
        traceId: generateTraceId(),
        userId: req.twiggyUser!.userId,
        surface: "rest",
        action: "add_to_cart",
        decision: "allow",
        details: { dish_id: parsed.dish_id, quantity: parsed.quantity }
      });
      res.json({ ok: true, data: cart });
    })
  );

  app.patch(
    "/api/cart/items/:dishId",
    checkCsrfOrigin,
    requireAuth,
    asyncRoute(async (req, res) => {
      const parsed = restUpdateCartItemSchema.parse(req.body);
      const cart = await updateCart(
        db,
        req.twiggyUser!.userId,
        {
          action: "SET_QUANTITY",
          dish_id: String(req.params.dishId),
          quantity: parsed.quantity,
          expected_cart_version: parsed.expected_cart_version,
          idempotency_key: parsed.idempotency_key
        },
        config.simulatorSpeedKph,
        config.maxItemQuantity
      );
      res.json({ ok: true, data: cart });
    })
  );

  app.delete(
    "/api/cart/items/:dishId",
    checkCsrfOrigin,
    requireAuth,
    asyncRoute(async (req, res) => {
      const cart = await updateCart(
        db,
        req.twiggyUser!.userId,
        { action: "REMOVE", dish_id: String(req.params.dishId) },
        config.simulatorSpeedKph,
        config.maxItemQuantity
      );
      res.json({ ok: true, data: cart });
    })
  );

  app.post(
    "/api/cart/clear",
    checkCsrfOrigin,
    requireAuth,
    asyncRoute(async (req, res) => {
      const cart = await updateCart(
        db,
        req.twiggyUser!.userId,
        { action: "CLEAR" },
        config.simulatorSpeedKph,
        config.maxItemQuantity
      );
      res.json({ ok: true, data: cart });
    })
  );

  app.post(
    "/api/cart/preview",
    checkCsrfOrigin,
    requireAuth,
    asyncRoute(async (req, res) => {
      const parsed = restPreviewOrderSchema.parse(req.body ?? {});
      const preview = await previewOrder(db, req.twiggyUser!.userId, parsed, config, clockNow);
      res.json({ ok: true, confirmation_id: preview.confirmation_id, data: preview });
    })
  );

  app.post(
    "/api/cart/preview/revoke",
    checkCsrfOrigin,
    requireAuth,
    asyncRoute(async (req, res) => {
      const { confirmation_id } = restPlaceOrderSchema.parse(req.body);
      await revokePreview(db, req.twiggyUser!.userId, confirmation_id);
      res.json({ ok: true, data: null });
    })
  );

  app.post(
    "/api/orders",
    checkCsrfOrigin,
    requireAuth,
    asyncRoute(async (req, res) => {
      const parsed = restPlaceOrderSchema.parse(req.body);
      const order = await placeOrder(db, req.twiggyUser!.userId, parsed, config, clockNow);
      orderEventHub.publish({
        orderId: order.order_id,
        userId: req.twiggyUser!.userId,
        sequence: 1,
        order
      });
      res.status(201).json({ ok: true, data: order });
    })
  );

  app.get(
    "/api/orders",
    requireAuth,
    asyncRoute(async (req, res) => {
      const orders = await listOrders(db, req.twiggyUser!.userId, 50);
      res.json({ ok: true, data: orders });
    })
  );

  app.get(
    "/api/orders/:id",
    requireAuth,
    asyncRoute(async (req, res) => {
      const order = await getOrder(db, req.twiggyUser!.userId, String(req.params.id));
      res.json({ ok: true, data: order });
    })
  );

  app.post(
    "/api/orders/:id/cancel",
    checkCsrfOrigin,
    requireAuth,
    asyncRoute(async (req, res) => {
      const parsed = restCancelOrderSchema.parse(req.body ?? {});
      const order = await cancelOrder(
        db,
        req.twiggyUser!.userId,
        String(req.params.id),
        parsed.reason,
        clockNow
      );
      orderEventHub.publish({
        orderId: order.order_id,
        userId: req.twiggyUser!.userId,
        sequence: order.status_timeline[order.status_timeline.length - 1]?.sequence ?? 2,
        order
      });
      res.json({ ok: true, data: order });
    })
  );

  // Authenticated SSE stream for owned order status updates
  app.get(
    "/api/orders/:id/events",
    requireAuth,
    asyncRoute(async (req, res) => {
      const orderId = String(req.params.id);
      const order = await getOrder(db, req.twiggyUser!.userId, orderId);

      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders?.();

      const lastIdHeader = req.headers["last-event-id"];
      const lastSeq = typeof lastIdHeader === "string" ? Number.parseInt(lastIdHeader, 10) || 0 : 0;

      // Replay missed events cleanly from DB
      const dbEvents = await db
        .select()
        .from(orderEvents)
        .where(eq(orderEvents.orderId, orderId))
        .orderBy(asc(orderEvents.sequence));

      for (const ev of dbEvents) {
        if (ev.sequence > lastSeq) {
          res.write(
            `id: ${ev.sequence}\nevent: order.event\ndata: ${JSON.stringify({
              sequence: ev.sequence,
              status: ev.status,
              occurred_at: ev.occurredAt.toISOString(),
              note: ev.note
            })}\n\n`
          );
        }
      }
      res.write(`event: order.snapshot\ndata: ${JSON.stringify(order)}\n\n`);

      const onUpdate = (evt: OrderUpdateEvent) => {
        if (evt.userId !== req.twiggyUser!.userId) return;
        res.write(
          `id: ${evt.sequence}\nevent: order.updated\ndata: ${JSON.stringify(evt.order)}\n\n`
        );
      };
      orderEventHub.on(`order:${orderId}`, onUpdate);

      const heartbeat = setInterval(() => {
        res.write(`: heartbeat ${Date.now()}\n\n`);
      }, 15_000);

      req.on("close", () => {
        clearInterval(heartbeat);
        orderEventHub.off(`order:${orderId}`, onUpdate);
      });
    })
  );

  // ---- Conversations & Streaming Genie Chat SSE ----
  app.get(
    "/api/conversations",
    requireAuth,
    asyncRoute(async (req, res) => {
      const rows = await db
        .select({
          id: conversations.id,
          title: conversations.title,
          state: conversations.state,
          updated_at: conversations.updatedAt,
          created_at: conversations.createdAt
        })
        .from(conversations)
        .where(eq(conversations.userId, req.twiggyUser!.userId))
        .orderBy(desc(conversations.updatedAt))
        .limit(30);
      res.json({
        ok: true,
        data: rows.map((r) => ({
          id: r.id,
          title: r.title,
          state: r.state,
          updated_at: r.updated_at.toISOString(),
          created_at: r.created_at.toISOString()
        }))
      });
    })
  );

  app.get(
    "/api/conversations/:id",
    requireAuth,
    asyncRoute(async (req, res) => {
      const convId = String(req.params.id);
      if (!/^[0-9a-f-]{36}$/i.test(convId)) {
        throw new TwiggyError({ code: "NOT_FOUND", message: "Conversation not found." });
      }
      const [conv] = await db
        .select({
          id: conversations.id,
          title: conversations.title,
          state: conversations.state,
          pendingClarification: conversations.pendingClarification,
          pendingCancelOrderId: conversations.pendingCancelOrderId,
          updatedAt: conversations.updatedAt
        })
        .from(conversations)
        .where(and(eq(conversations.id, convId), eq(conversations.userId, req.twiggyUser!.userId)))
        .limit(1);
      if (!conv) {
        throw new TwiggyError({ code: "NOT_FOUND", message: "Conversation not found." });
      }
      const msgs = await db
        .select({
          id: messages.id,
          client_message_id: messages.clientMessageId,
          role: messages.role,
          content: messages.content,
          metadata: messages.metadataJson,
          created_at: messages.createdAt
        })
        .from(messages)
        .where(eq(messages.conversationId, conv.id))
        .orderBy(asc(messages.createdAt));

      res.json({
        ok: true,
        data: {
          conversation: {
            id: conv.id,
            title: conv.title,
            state: conv.state,
            pending_clarification: conv.pendingClarification,
            pending_cancel_order_id: conv.pendingCancelOrderId,
            updated_at: conv.updatedAt.toISOString()
          },
          messages: msgs.map((m) => ({
            ...m,
            created_at: m.created_at.toISOString()
          }))
        }
      });
    })
  );

  app.post("/api/chat", checkCsrfOrigin, chatLimiter, requireAuth, async (req, res) => {
    let parsed;
    try {
      parsed = chatRequestSchema.parse(req.body);
    } catch (err) {
      sendError(res, err);
      return;
    }

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    let closed = false;
    req.on("close", () => {
      closed = true;
    });

    const emit = (event: { type: string } & Record<string, unknown>) => {
      if (closed) return;
      res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    };
    const heartbeat = setInterval(() => {
      if (!closed) res.write(": heartbeat\n\n");
    }, 10_000);

    try {
      await runGenieTurn({
        db,
        config,
        userId: req.twiggyUser!.userId,
        bearerToken: req.twiggyRawToken!,
        request: parsed,
        emit: (evt) => emit(evt as { type: string } & Record<string, unknown>)
      });
    } catch (err) {
      const te = toTwiggyError(err);
      emit({ type: "error", code: te.code, message: te.message });
    } finally {
      clearInterval(heartbeat);
      if (!closed) res.end();
    }
  });

  // ---- Audit & Eval Evidence Dashboard ----
  app.get(
    "/api/audit/events",
    requireAuth,
    asyncRoute(async (req, res) => {
      const pseudo = userPseudonym(req.twiggyUser!.userId);
      const rows = await db
        .select()
        .from(policyEvents)
        .where(eq(policyEvents.userPseudonym, pseudo))
        .orderBy(desc(policyEvents.createdAt))
        .limit(50);
      res.json({
        ok: true,
        data: rows.map((r) => ({
          id: r.id,
          trace_id: r.traceId,
          surface: r.surface,
          action: r.action,
          decision: r.decision,
          reason_code: r.reasonCode,
          details: r.detailJson,
          created_at: r.createdAt.toISOString()
        }))
      });
    })
  );

  app.get("/api/evals/latest", (_req, res) => {
    const repoRoot = path.resolve(__dirname, "../../..");
    const reportsDir = path.join(repoRoot, "evals/reports");
    const evalPath = path.join(reportsDir, "latest-eval.json");
    const secPath = path.join(reportsDir, "latest-security.json");
    const evalReport = fs.existsSync(evalPath)
      ? JSON.parse(fs.readFileSync(evalPath, "utf8"))
      : null;
    const securityReport = fs.existsSync(secPath)
      ? JSON.parse(fs.readFileSync(secPath, "utf8"))
      : null;
    res.json({
      ok: true,
      data: {
        eval_report: evalReport,
        security_report: securityReport
      }
    });
  });

  // ---- Remote MCP Streamable HTTP Server at EXACTLY /mcp ----
  const mcpMiddlewares = createMcpExpressMiddlewares(db, config, logger, clockNow);
  app.all("/mcp", ...mcpMiddlewares);

  // ---- Production static frontend serving (same origin) ----
  const webDist = path.resolve(__dirname, "../../web/dist");
  if (fs.existsSync(webDist)) {
    app.use(express.static(webDist));
    app.get(/^(?!\/api\/|\/mcp(?:\/|$)|\/healthz|\/readyz).*/, (_req, res) => {
      res.sendFile(path.join(webDist, "index.html"));
    });
  }

  // Fallback 404 & error handler (never leaks stack traces)
  app.use((_req, res) => {
    res.status(404).json({ ok: false, error: { code: "NOT_FOUND", message: "Route not found." } });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    logger.error(
      { err: err instanceof Error ? err.message : String(err) },
      "unhandled express error"
    );
    sendError(res, err);
  });

  return app;
}
