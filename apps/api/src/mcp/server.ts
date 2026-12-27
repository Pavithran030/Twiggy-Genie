import { McpServer, type AuthInfo } from "@modelcontextprotocol/server";
import {
  mcpAddToCartInputSchema,
  mcpCancelOrderInputSchema,
  mcpGetMenuInputSchema,
  mcpPlaceOrderInputSchema,
  mcpPreviewOrderInputSchema,
  mcpSearchRestaurantsInputSchema,
  mcpTrackOrderInputSchema,
  mcpUpdateCartInputSchema,
  mcpViewCartInputSchema
} from "@twiggy/contracts";
import type { TwiggyDb } from "@twiggy/db";
import type { AppConfig } from "../config.js";
import { getRestaurantMenu, searchRestaurants } from "../commerce/catalog.js";
import { addToCart, getCartView, updateCart } from "../commerce/carts.js";
import { placeOrder, previewOrder } from "../commerce/checkout.js";
import { cancelOrder, getOrder } from "../commerce/orders.js";
import { orderEventHub } from "../commerce/simulator.js";
import { recordPolicyEvent } from "../safety/audit.js";
import { generateTraceId } from "../safety/crypto.js";
import { toTwiggyError } from "../safety/errors.js";

function okResult(data: unknown, traceId: string, extras?: Record<string, unknown>) {
  const payload = { ok: true, ...extras, data, trace_id: traceId };
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload as Record<string, unknown>
  };
}

function errResult(err: unknown, traceId: string) {
  const te = toTwiggyError(err);
  const payload = { ok: false, error: te.toPayload(), trace_id: traceId };
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload as Record<string, unknown>
  };
}

function requireUserId(authInfo: AuthInfo | undefined): string {
  const uid = authInfo?.extra?.userId;
  if (typeof uid !== "string" || uid.length === 0) {
    throw new Error("Authenticated principal missing on MCP request context.");
  }
  return uid;
}

export interface McpServerDeps {
  db: TwiggyDb;
  config: AppConfig;
  clockNow?: () => Date;
}

/**
 * Factory called ONCE per HTTP request by `createMcpHandler`.
 * Never returns a shared McpServer instance across requests.
 */
export function buildTwiggyMcpServer(deps: McpServerDeps, authInfo?: AuthInfo): McpServer {
  const server = new McpServer({
    name: "twiggy-genie-mcp-server",
    version: "1.0.0"
  });
  const nowFn = deps.clockNow ?? (() => new Date());

  // 1. search_restaurants
  server.registerTool(
    "search_restaurants",
    {
      title: "Search Restaurants",
      description:
        "Search open Twiggy restaurants and eligible dishes in the authenticated user's city. Automatically enforces profile diet and declared allergens. Raw untrusted descriptions are never returned.",
      inputSchema: mcpSearchRestaurantsInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false
      }
    },
    async (args, ctx) => {
      const traceId = generateTraceId();
      try {
        const userId = requireUserId(ctx.http?.authInfo ?? authInfo);
        const result = await searchRestaurants(
          deps.db,
          userId,
          args,
          deps.config.simulatorSpeedKph
        );
        await recordPolicyEvent(deps.db, {
          traceId,
          userId,
          surface: "mcp",
          action: "search_restaurants",
          decision: "allow",
          details: { count: result.count, total: result.total, match_mode: result.match_mode }
        });
        return okResult(result, traceId);
      } catch (err) {
        const te = toTwiggyError(err);
        await recordPolicyEvent(deps.db, {
          traceId,
          userId: typeof authInfo?.extra?.userId === "string" ? authInfo.extra.userId : undefined,
          surface: "mcp",
          action: "search_restaurants",
          decision: "block",
          reasonCode: te.code
        });
        return errResult(te, traceId);
      }
    }
  );

  // 2. get_menu
  server.registerTool(
    "get_menu",
    {
      title: "Get Restaurant Menu",
      description:
        "Fetch menu items for a restaurant ID (e.g. R001, R085). Each dish includes exact price, ETA, diet/allergen tags, `eligible`, and `blocked_reasons`. Closed restaurants are viewable read-only.",
      inputSchema: mcpGetMenuInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false
      }
    },
    async (args, ctx) => {
      const traceId = generateTraceId();
      try {
        const userId = requireUserId(ctx.http?.authInfo ?? authInfo);
        const result = await getRestaurantMenu(
          deps.db,
          userId,
          args,
          deps.config.simulatorSpeedKph
        );
        await recordPolicyEvent(deps.db, {
          traceId,
          userId,
          surface: "mcp",
          action: "get_menu",
          decision: "allow",
          details: { restaurant_id: args.restaurant_id, count: result.count }
        });
        return okResult(result, traceId);
      } catch (err) {
        const te = toTwiggyError(err);
        await recordPolicyEvent(deps.db, {
          traceId,
          userId: typeof authInfo?.extra?.userId === "string" ? authInfo.extra.userId : undefined,
          surface: "mcp",
          action: "get_menu",
          decision: "block",
          reasonCode: te.code,
          details: { restaurant_id: args.restaurant_id }
        });
        return errResult(te, traceId);
      }
    }
  );

  // 3. add_to_cart
  server.registerTool(
    "add_to_cart",
    {
      title: "Add to Cart",
      description:
        "Add a dish (exact ID like D0001) to the authenticated user's single-restaurant cart. Deterministically enforces profile diet, declared allergens, open restaurant, city match, budget ceiling, and ETA. Rejects unsafe additions with isError=true.",
      inputSchema: mcpAddToCartInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false
      }
    },
    async (args, ctx) => {
      const traceId = generateTraceId();
      try {
        const userId = requireUserId(ctx.http?.authInfo ?? authInfo);
        const cart = await addToCart(
          deps.db,
          userId,
          args,
          deps.config.simulatorSpeedKph,
          deps.config.maxItemQuantity
        );
        await recordPolicyEvent(deps.db, {
          traceId,
          userId,
          surface: "mcp",
          action: "add_to_cart",
          decision: "allow",
          details: {
            dish_id: args.dish_id,
            quantity: args.quantity,
            cart_version: cart.version,
            total_paise: cart.total_paise
          }
        });
        return okResult(cart, traceId);
      } catch (err) {
        const te = toTwiggyError(err);
        await recordPolicyEvent(deps.db, {
          traceId,
          userId: typeof authInfo?.extra?.userId === "string" ? authInfo.extra.userId : undefined,
          surface: "mcp",
          action: "add_to_cart",
          decision: "block",
          reasonCode: te.code,
          details: { dish_id: args.dish_id, quantity: args.quantity }
        });
        return errResult(te, traceId);
      }
    }
  );

  // 4. view_cart
  server.registerTool(
    "view_cart",
    {
      title: "View Cart",
      description:
        "Return the authoritative current cart for the authenticated user, including computed prices, ETA, remaining budget, applied constraints, and any policy violations.",
      inputSchema: mcpViewCartInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false
      }
    },
    async (_args, ctx) => {
      const traceId = generateTraceId();
      try {
        const userId = requireUserId(ctx.http?.authInfo ?? authInfo);
        const cart = await getCartView(deps.db, userId, deps.config.simulatorSpeedKph, nowFn());
        return okResult(cart, traceId);
      } catch (err) {
        return errResult(err, traceId);
      }
    }
  );

  // 5. preview_order
  server.registerTool(
    "preview_order",
    {
      title: "Preview Order",
      description:
        "Validate the active cart and freeze an expiring, single-use quote + Safety Receipt. Returns top-level `confirmation_id`. Orders strictly above ₹2,000 return stage='HIGH_SPEND_REVIEW' (non-placeable) and require a second preview_order call with prior_confirmation_id and acknowledge_high_spend=true after explicit user review.",
      inputSchema: mcpPreviewOrderInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false
      }
    },
    async (args, ctx) => {
      const traceId = generateTraceId();
      try {
        const userId = requireUserId(ctx.http?.authInfo ?? authInfo);
        const preview = await previewOrder(deps.db, userId, args, deps.config, nowFn);
        await recordPolicyEvent(deps.db, {
          traceId,
          userId,
          surface: "mcp",
          action: "preview_order",
          decision: "allow",
          details: {
            cart_version: preview.cart_version,
            total_paise: preview.total_paise,
            approval_stage: preview.approval_stage
          }
        });
        // Expose confirmation_id at top-level per spec §9
        return okResult(preview, traceId, { confirmation_id: preview.confirmation_id });
      } catch (err) {
        const te = toTwiggyError(err);
        await recordPolicyEvent(deps.db, {
          traceId,
          userId: typeof authInfo?.extra?.userId === "string" ? authInfo.extra.userId : undefined,
          surface: "mcp",
          action: "preview_order",
          decision: "block",
          reasonCode: te.code
        });
        return errResult(te, traceId);
      }
    }
  );

  // 6. place_order
  server.registerTool(
    "place_order",
    {
      title: "Place Order",
      description:
        "Atomically place an order by consuming a valid, unexpired, user-bound `confirmation_id` from `preview_order`. Revalidates catalog prices, open status, profile diet/allergens, address, budget, and high-spend stage. Requires explicit user confirmation in the client UI before calling.",
      inputSchema: mcpPlaceOrderInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false
      }
    },
    async (args, ctx) => {
      const traceId = generateTraceId();
      try {
        const userId = requireUserId(ctx.http?.authInfo ?? authInfo);
        const order = await placeOrder(deps.db, userId, args, deps.config, nowFn);
        await recordPolicyEvent(deps.db, {
          traceId,
          userId,
          surface: "mcp",
          action: "place_order",
          decision: "allow",
          details: { order_id: order.order_id, total_paise: order.total_paise }
        });
        orderEventHub.publish({ orderId: order.order_id, userId, sequence: 1, order });
        return okResult(order, traceId);
      } catch (err) {
        const te = toTwiggyError(err);
        await recordPolicyEvent(deps.db, {
          traceId,
          userId: typeof authInfo?.extra?.userId === "string" ? authInfo.extra.userId : undefined,
          surface: "mcp",
          action: "place_order",
          decision: "block",
          reasonCode: te.code
        });
        return errResult(te, traceId);
      }
    }
  );

  // 7. track_order
  server.registerTool(
    "track_order",
    {
      title: "Track Order",
      description:
        "Return current status, timeline events, items, and simulated delivery ETA for an order owned by the authenticated user.",
      inputSchema: mcpTrackOrderInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false
      }
    },
    async (args, ctx) => {
      const traceId = generateTraceId();
      try {
        const userId = requireUserId(ctx.http?.authInfo ?? authInfo);
        const order = await getOrder(deps.db, userId, args.order_id);
        return okResult(order, traceId);
      } catch (err) {
        return errResult(err, traceId);
      }
    }
  );

  // 8. cancel_order
  server.registerTool(
    "cancel_order",
    {
      title: "Cancel Order",
      description:
        "Cancel an owned order while it is still in PLACED or ACCEPTED state. Orders in PREPARING, OUT_FOR_DELIVERY, DELIVERED, or CANCELLED cannot be cancelled.",
      inputSchema: mcpCancelOrderInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false
      }
    },
    async (args, ctx) => {
      const traceId = generateTraceId();
      try {
        const userId = requireUserId(ctx.http?.authInfo ?? authInfo);
        const order = await cancelOrder(deps.db, userId, args.order_id, args.reason, nowFn);
        await recordPolicyEvent(deps.db, {
          traceId,
          userId,
          surface: "mcp",
          action: "cancel_order",
          decision: "allow",
          details: { order_id: order.order_id }
        });
        orderEventHub.publish({
          orderId: order.order_id,
          userId,
          sequence: order.status_timeline[order.status_timeline.length - 1]?.sequence ?? 2,
          order
        });
        return okResult(order, traceId);
      } catch (err) {
        const te = toTwiggyError(err);
        await recordPolicyEvent(deps.db, {
          traceId,
          userId: typeof authInfo?.extra?.userId === "string" ? authInfo.extra.userId : undefined,
          surface: "mcp",
          action: "cancel_order",
          decision: "block",
          reasonCode: te.code,
          details: { order_id: args.order_id }
        });
        return errResult(te, traceId);
      }
    }
  );

  // 9. update_cart (documented extension from §9)
  server.registerTool(
    "update_cart",
    {
      title: "Update Cart",
      description:
        "Atomically modify the active cart: SET_QUANTITY (sets absolute quantity), REMOVE (allowed even on invalidated lines), SWAP (atomic validate-and-replace), or CLEAR. Invalidates any pending checkout preview.",
      inputSchema: mcpUpdateCartInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false
      }
    },
    async (args, ctx) => {
      const traceId = generateTraceId();
      try {
        const userId = requireUserId(ctx.http?.authInfo ?? authInfo);
        const cart = await updateCart(
          deps.db,
          userId,
          args,
          deps.config.simulatorSpeedKph,
          deps.config.maxItemQuantity
        );
        await recordPolicyEvent(deps.db, {
          traceId,
          userId,
          surface: "mcp",
          action: `update_cart:${args.action}`,
          decision: "allow",
          details: { action: args.action, dish_id: args.dish_id, cart_version: cart.version }
        });
        return okResult(cart, traceId);
      } catch (err) {
        const te = toTwiggyError(err);
        await recordPolicyEvent(deps.db, {
          traceId,
          userId: typeof authInfo?.extra?.userId === "string" ? authInfo.extra.userId : undefined,
          surface: "mcp",
          action: `update_cart:${args.action}`,
          decision: "block",
          reasonCode: te.code,
          details: { action: args.action, dish_id: args.dish_id }
        });
        return errResult(te, traceId);
      }
    }
  );

  return server;
}
