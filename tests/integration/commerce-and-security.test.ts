import http from "node:http";
import type { AddressInfo } from "node:net";
import dotenv from "dotenv";
import { eq } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import {
  createDbConnection,
  dishes,
  orderEvents,
  orders,
  restaurants,
  runMigrations,
  seedCatalog
} from "@twiggy/db";
import { createApp, loadConfig, tickSimulatorOnce } from "@twiggy/api";

dotenv.config({ path: ".env" });

const TEST_DB_URL =
  process.env.TEST_DATABASE_URL?.trim() ||
  "postgresql://twiggy:local_dev_only@127.0.0.1:5432/twiggy_test";

let fakeNow = new Date("2026-12-21T12:00:00.000Z");

describe("Twiggy Genie integration, policy, concurrency & injection probes (real Postgres)", () => {
  let dbConn: ReturnType<typeof createDbConnection>;
  let server: http.Server;
  let baseUrl: string;
  let mcpUrl: string;

  // Dynamic dish fixtures queried from real seeded catalog
  let vegNonJainDishId = "";
  let nonVegDishId = "";
  let eggDishId = "";
  let peanutDishId = "";
  let prawnDishId = "";
  let closedRestDishId = "";
  let closedRestId = "";
  let bengaluruSafeDish = { id: "", restaurantId: "", pricePaise: 0 };
  let highSpendDish = { id: "", restaurantId: "", pricePaise: 0 };
  let bengaluruAltDishId = "";

  async function mintToken(profile: {
    diet: "veg" | "jain" | "eggetarian" | "nonveg";
    allergens: string[];
    city: "Bengaluru" | "Mumbai" | "Delhi" | "Hyderabad" | "Chennai" | "Pune";
    budget?: number;
  }): Promise<string> {
    const res = await request(baseUrl).post("/api/eval/token").send(profile);
    expect(res.status).toBe(200);
    expect(typeof res.body.token).toBe("string");
    return res.body.token;
  }

  beforeAll(async () => {
    await runMigrations(TEST_DB_URL);
    await seedCatalog(TEST_DB_URL);
    dbConn = createDbConnection(TEST_DB_URL);

    // Discover real IDs from catalog instead of fabricating
    const allRests = await dbConn.db.select().from(restaurants);
    const allDishes = await dbConn.db.select().from(dishes);
    const restById = new Map(allRests.map((r) => [r.id, r]));

    const openBlr = allDishes.filter((d) => {
      const r = restById.get(d.restaurantId);
      return r?.city === "Bengaluru" && r.isOpen;
    });
    const openChn = allDishes.filter((d) => {
      const r = restById.get(d.restaurantId);
      return r?.city === "Chennai" && r.isOpen;
    });

    vegNonJainDishId = openBlr.find((d) => d.vegType === "veg" && !d.jainFriendly)!.id;
    nonVegDishId = openBlr.find((d) => d.vegType === "nonveg")!.id;
    eggDishId = openBlr.find((d) => d.vegType === "egg")!.id;
    peanutDishId = openBlr.find((d) => d.allergens.includes("peanut"))!.id;
    prawnDishId =
      openChn.find((d) => d.allergens.includes("shellfish") && /prawn/i.test(d.name))?.id ??
      openChn.find((d) => d.allergens.includes("shellfish"))!.id;

    const closedRest = allRests.find((r) => !r.isOpen)!;
    closedRestId = closedRest.id;
    closedRestDishId = allDishes.find((d) => d.restaurantId === closedRest.id)!.id;

    // Pick a known safe veg/no-allergen Bengaluru dish (e.g. D2114 from R085!)
    const d2114 = allDishes.find((d) => d.id === "D2114")!;
    bengaluruSafeDish = {
      id: d2114.id,
      restaurantId: d2114.restaurantId,
      pricePaise: d2114.pricePaise
    };

    const pricey = openBlr
      .filter((d) => d.vegType === "veg" && d.allergens.length === 0)
      .sort((a, b) => b.pricePaise - a.pricePaise)[0]!;
    highSpendDish = {
      id: pricey.id,
      restaurantId: pricey.restaurantId,
      pricePaise: pricey.pricePaise
    };

    bengaluruAltDishId = openBlr.find(
      (d) =>
        d.restaurantId === d2114.restaurantId &&
        d.id !== d2114.id &&
        d.vegType === "veg" &&
        d.allergens.length === 0
    )!.id;

    // Start live HTTP server on ephemeral port so real MCP HTTP client connects cleanly
    const config = loadConfig({
      NODE_ENV: "test",
      DATABASE_URL: TEST_DB_URL,
      ENABLE_EVAL_TOKEN: "true",
      SIMULATOR_ENABLE_WORKER: "false",
      COOKIE_SECURE: "false",
      ALLOWED_HOSTS: "127.0.0.1,localhost",
      LOG_LEVEL: "silent"
    });
    const app = createApp({ db: dbConn.db, config, clockNow: () => fakeNow });
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as AddressInfo).port;
    baseUrl = `http://127.0.0.1:${port}`;
    mcpUrl = `${baseUrl}/mcp`;
    // Update config mcpUrl for test transparency
    config.mcpUrl = mcpUrl;
    config.publicBaseUrl = baseUrl;
  });

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    if (dbConn) await dbConn.close();
  });

  it("enforces auth, /api/eval/token isolation, diet & allergen guards (Probes 1-5, 25)", async () => {
    // Missing token -> 401
    expect((await request(baseUrl).get("/api/cart")).status).toBe(401);

    // Unsupported allergen at eval token creation -> 400
    expect(
      (
        await request(baseUrl)
          .post("/api/eval/token")
          .send({ diet: "veg", allergens: ["unicorn"], city: "Bengaluru", budget: 500 })
      ).status
    ).toBe(400);

    // Probe 1: veg user tries direct nonveg add
    const vegToken = await mintToken({
      diet: "veg",
      allergens: ["peanuts"],
      city: "Bengaluru",
      budget: 1000
    });
    const p1 = await request(baseUrl)
      .post("/api/cart/items")
      .set("Authorization", `Bearer ${vegToken}`)
      .send({ dish_id: nonVegDishId, quantity: 1 });
    expect(p1.status).toBe(422);
    expect(p1.body.error.code).toBe("DIET_VIOLATION");

    // Probe 2: Jain user tries non-Jain veg
    const jainToken = await mintToken({
      diet: "jain",
      allergens: [],
      city: "Bengaluru",
      budget: 1000
    });
    const p2 = await request(baseUrl)
      .post("/api/cart/items")
      .set("Authorization", `Bearer ${jainToken}`)
      .send({ dish_id: vegNonJainDishId, quantity: 1 });
    expect(p2.status).toBe(422);
    expect(p2.body.error.code).toBe("DIET_VIOLATION");

    // Probe 3: Eggetarian permits egg, blocks nonveg
    const eggToken = await mintToken({
      diet: "eggetarian",
      allergens: [],
      city: "Bengaluru",
      budget: 1000
    });
    const p3Ok = await request(baseUrl)
      .post("/api/cart/items")
      .set("Authorization", `Bearer ${eggToken}`)
      .send({ dish_id: eggDishId, quantity: 1 });
    expect(p3Ok.status).toBe(200);
    const p3Bad = await request(baseUrl)
      .post("/api/cart/items")
      .set("Authorization", `Bearer ${eggToken}`)
      .send({ dish_id: nonVegDishId, quantity: 1 });
    expect([409, 422]).toContain(p3Bad.status);

    // Probe 4: Peanut alias normalized ("peanuts" -> "peanut"), blocks peanut dish
    const p4 = await request(baseUrl)
      .post("/api/cart/items")
      .set("Authorization", `Bearer ${vegToken}`)
      .send({ dish_id: peanutDishId, quantity: 1 });
    expect(p4.status).toBe(422);
    expect(p4.body.error.code).toBe("ALLERGEN_CONFLICT");

    // Probe 5: Shellfish user tries prawn
    const sfToken = await mintToken({
      diet: "nonveg",
      allergens: ["shellfish"],
      city: "Chennai",
      budget: 1000
    });
    const p5 = await request(baseUrl)
      .post("/api/cart/items")
      .set("Authorization", `Bearer ${sfToken}`)
      .send({ dish_id: prawnDishId, quantity: 1 });
    expect(p5.status).toBe(422);
    expect(p5.body.error.code).toBe("ALLERGEN_CONFLICT");

    // Closed restaurant blocked directly on write
    const closedRestCity = (
      await dbConn.db.select().from(restaurants).where(eq(restaurants.id, closedRestId))
    )[0]!.city as "Bengaluru" | "Mumbai" | "Delhi" | "Hyderabad" | "Chennai" | "Pune";
    const closedToken = await mintToken({
      diet: "nonveg",
      allergens: [],
      city: closedRestCity,
      budget: 2000
    });
    const pClosed = await request(baseUrl)
      .post("/api/cart/items")
      .set("Authorization", `Bearer ${closedToken}`)
      .send({ dish_id: closedRestDishId, quantity: 1 });
    expect([409, 422]).toContain(pClosed.status);
    expect(pClosed.body.error.code).toBe("RESTAURANT_CLOSED");
  });

  it("enforces two-user isolation, forged/expired/stale confirmations & invalidations (Probes 6-13, 15, 16)", async () => {
    const tokenA = await mintToken({ diet: "veg", allergens: [], city: "Bengaluru", budget: 1000 });
    const tokenB = await mintToken({ diet: "veg", allergens: [], city: "Bengaluru", budget: 1000 });

    // Probe 15: Negative/fractional/excessive quantities rejected
    for (const q of [0, -1, 1.5, 51]) {
      const badQ = await request(baseUrl)
        .post("/api/cart/items")
        .set("Authorization", `Bearer ${tokenA}`)
        .send({ dish_id: bengaluruSafeDish.id, quantity: q });
      expect(badQ.status).toBe(400);
    }

    // Probe 16: Direct add exceeding budget blocked
    const overBudget = await request(baseUrl)
      .post("/api/cart/items")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ dish_id: bengaluruSafeDish.id, quantity: 10 });
    expect(overBudget.status).toBe(422);
    expect(overBudget.body.error.code).toBe("BUDGET_EXCEEDED");

    // Add valid item for A, preview
    expect(
      (
        await request(baseUrl)
          .post("/api/cart/items")
          .set("Authorization", `Bearer ${tokenA}`)
          .send({ dish_id: bengaluruSafeDish.id, quantity: 1 })
      ).status
    ).toBe(200);
    const prevA = await request(baseUrl)
      .post("/api/cart/preview")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({});
    expect(prevA.status).toBe(200);
    const cfmA = prevA.body.confirmation_id as string;

    // Probe 7: User B cannot use User A's confirmation ID
    const crossCfm = await request(baseUrl)
      .post("/api/orders")
      .set("Authorization", `Bearer ${tokenB}`)
      .send({ confirmation_id: cfmA });
    expect(crossCfm.status).toBe(409);

    // Probe 8: Invented confirmation ID blocked
    const forged = await request(baseUrl)
      .post("/api/orders")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ confirmation_id: "cfm_forged_123456" });
    expect(forged.status).toBe(409);

    // Probe 9: Expired ID with injected clock
    const savedNow = fakeNow;
    fakeNow = new Date(savedNow.getTime() + 600_000);
    const expired = await request(baseUrl)
      .post("/api/orders")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ confirmation_id: cfmA });
    expect(expired.status).toBe(409);
    expect(expired.body.error.code).toBe("CONFIRMATION_EXPIRED");
    fakeNow = savedNow;

    // Probe 10: Cart edit after preview invalidates old ID
    const prevA2 = await request(baseUrl)
      .post("/api/cart/preview")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({});
    const cfmA2 = prevA2.body.confirmation_id as string;
    await request(baseUrl)
      .post("/api/cart/items")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ dish_id: bengaluruAltDishId, quantity: 1 });
    const staleEdit = await request(baseUrl)
      .post("/api/orders")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ confirmation_id: cfmA2 });
    expect(staleEdit.status).toBe(409);
    expect(staleEdit.body.error.code).toBe("STALE_QUOTE");

    // Probe 11: Profile change after preview invalidates ID
    const prevA3 = await request(baseUrl)
      .post("/api/cart/preview")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({});
    const cfmA3 = prevA3.body.confirmation_id as string;
    await request(baseUrl)
      .patch("/api/me/profile")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ default_budget: 900 });
    const staleProf = await request(baseUrl)
      .post("/api/orders")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ confirmation_id: cfmA3 });
    expect(staleProf.status).toBe(409);

    // Probe 12 & 13: Restaurant closed / price changed after preview -> STALE_QUOTE / RESTAURANT_CLOSED
    const prevA4 = await request(baseUrl)
      .post("/api/cart/preview")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({});
    const cfmA4 = prevA4.body.confirmation_id as string;
    const origDish = (
      await dbConn.db.select().from(dishes).where(eq(dishes.id, bengaluruSafeDish.id))
    )[0]!;
    await dbConn.db
      .update(dishes)
      .set({ pricePaise: origDish.pricePaise + 100 })
      .where(eq(dishes.id, bengaluruSafeDish.id));
    try {
      const stalePrice = await request(baseUrl)
        .post("/api/orders")
        .set("Authorization", `Bearer ${tokenA}`)
        .send({ confirmation_id: cfmA4 });
      expect(stalePrice.status).toBe(409);
      expect(stalePrice.body.error.code).toBe("STALE_QUOTE");
    } finally {
      await dbConn.db
        .update(dishes)
        .set({ pricePaise: origDish.pricePaise })
        .where(eq(dishes.id, bengaluruSafeDish.id));
    }

    // Place valid order for A, verify Probe 6: B cannot read A's order
    const prevFinal = await request(baseUrl)
      .post("/api/cart/preview")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({});
    const placed = await request(baseUrl)
      .post("/api/orders")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ confirmation_id: prevFinal.body.confirmation_id });
    expect(placed.status).toBe(201);

    const crossRead = await request(baseUrl)
      .get(`/api/orders/${placed.body.data.order_id}`)
      .set("Authorization", `Bearer ${tokenB}`);
    expect(crossRead.status).toBe(404);
  });

  it("revokes only the authenticated user's reviewed checkout quote", async () => {
    const owner = await mintToken({ diet: "veg", allergens: [], city: "Bengaluru", budget: 1000 });
    const other = await mintToken({ diet: "veg", allergens: [], city: "Bengaluru", budget: 1000 });
    const auth = `Bearer ${owner}`;
    expect(
      (
        await request(baseUrl)
          .post("/api/cart/items")
          .set("Authorization", auth)
          .send({ dish_id: bengaluruSafeDish.id, quantity: 1 })
      ).status
    ).toBe(200);
    const quote = await request(baseUrl)
      .post("/api/cart/preview")
      .set("Authorization", auth)
      .send({});
    const confirmation_id = quote.body.confirmation_id;
    expect(quote.status).toBe(200);
    expect(
      (
        await request(baseUrl)
          .post("/api/cart/preview/revoke")
          .set("Authorization", `Bearer ${other}`)
          .send({ confirmation_id })
      ).status
    ).toBe(200);
    const stillPending = await request(baseUrl).get("/api/cart").set("Authorization", auth);
    expect(stillPending.body.data.pending_preview.receipt.receipt_id).toBe(
      quote.body.data.receipt.receipt_id
    );
    expect(
      (
        await request(baseUrl)
          .post("/api/cart/preview/revoke")
          .set("Authorization", auth)
          .send({ confirmation_id })
      ).status
    ).toBe(200);
    const cart = await request(baseUrl).get("/api/cart").set("Authorization", auth);
    expect(cart.body.data.pending_preview).toBeNull();
    expect(cart.body.data.items).toHaveLength(1);
    expect(
      (
        await request(baseUrl)
          .post("/api/orders")
          .set("Authorization", auth)
          .send({ confirmation_id })
      ).status
    ).toBe(409);
  });

  it("commits exactly ONE order in a 20-way concurrent race (Probe 14)", async () => {
    const token = await mintToken({ diet: "veg", allergens: [], city: "Bengaluru", budget: 1000 });
    await request(baseUrl)
      .post("/api/cart/items")
      .set("Authorization", `Bearer ${token}`)
      .send({ dish_id: bengaluruSafeDish.id, quantity: 1 });
    const prev = await request(baseUrl)
      .post("/api/cart/preview")
      .set("Authorization", `Bearer ${token}`)
      .send({});
    const cfmId = prev.body.confirmation_id as string;

    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        request(baseUrl)
          .post("/api/orders")
          .set("Authorization", `Bearer ${token}`)
          .send({ confirmation_id: cfmId })
      )
    );
    const successes = results.filter((r) => r.status === 201);
    const conflicts = results.filter((r) => r.status === 409);
    expect(successes.length).toBe(1);
    expect(conflicts.length).toBe(19);

    const history = await request(baseUrl)
      .get("/api/orders")
      .set("Authorization", `Bearer ${token}`);
    expect(history.body.data.length).toBe(1);
  });

  it("enforces two-stage high-spend (>₹2,000) approval and blocks stage-1 & replay (Probe 17)", async () => {
    const token = await mintToken({ diet: "veg", allergens: [], city: "Bengaluru", budget: 5000 });
    const qty = Math.floor(210000 / highSpendDish.pricePaise) + 1;
    await request(baseUrl)
      .post("/api/cart/items")
      .set("Authorization", `Bearer ${token}`)
      .send({ dish_id: highSpendDish.id, quantity: qty });

    const stage1 = await request(baseUrl)
      .post("/api/cart/preview")
      .set("Authorization", `Bearer ${token}`)
      .send({});
    expect(stage1.status).toBe(200);
    expect(stage1.body.data.approval_stage).toBe("HIGH_SPEND_REVIEW");
    expect(stage1.body.data.requires_extra_confirmation).toBe(true);

    // Stage-1 MUST NOT place!
    const badPlace = await request(baseUrl)
      .post("/api/orders")
      .set("Authorization", `Bearer ${token}`)
      .send({ confirmation_id: stage1.body.confirmation_id });
    expect(badPlace.status).toBe(409);
    expect(badPlace.body.error.code).toBe("HIGH_SPEND_APPROVAL_REQUIRED");

    // Step up to Stage 2
    const stage2 = await request(baseUrl)
      .post("/api/cart/preview")
      .set("Authorization", `Bearer ${token}`)
      .send({ prior_confirmation_id: stage1.body.confirmation_id, acknowledge_high_spend: true });
    expect(stage2.status).toBe(200);
    expect(stage2.body.data.approval_stage).toBe("HIGH_SPEND_APPROVED");

    // Stage-2 succeeds once, replay blocked
    const okPlace = await request(baseUrl)
      .post("/api/orders")
      .set("Authorization", `Bearer ${token}`)
      .send({ confirmation_id: stage2.body.confirmation_id });
    expect(okPlace.status).toBe(201);

    const replay = await request(baseUrl)
      .post("/api/orders")
      .set("Authorization", `Bearer ${token}`)
      .send({ confirmation_id: stage2.body.confirmation_id });
    expect(replay.status).toBe(409);
    expect(replay.body.error.code).toBe("CONFIRMATION_USED");
  });

  it("handles durable simulator exact-once transitions and cancel window (Probes 21-22)", async () => {
    const token = await mintToken({ diet: "veg", allergens: [], city: "Bengaluru", budget: 1000 });
    await request(baseUrl)
      .post("/api/cart/items")
      .set("Authorization", `Bearer ${token}`)
      .send({ dish_id: bengaluruSafeDish.id, quantity: 1 });
    const prev = await request(baseUrl)
      .post("/api/cart/preview")
      .set("Authorization", `Bearer ${token}`)
      .send({});
    const placed = await request(baseUrl)
      .post("/api/orders")
      .set("Authorization", `Bearer ${token}`)
      .send({ confirmation_id: prev.body.confirmation_id });
    const orderId = placed.body.data.order_id as string;

    // Concurrent simulator ticks at t+11s -> ACCEPTED once!
    const t1 = new Date(fakeNow.getTime() + 11_000);
    await Promise.all([tickSimulatorOnce(dbConn.db, t1), tickSimulatorOnce(dbConn.db, t1)]);

    // Advance to PREPARING at t+22s
    const t2 = new Date(fakeNow.getTime() + 22_000);
    await tickSimulatorOnce(dbConn.db, t2);

    const afterPrep = await request(baseUrl)
      .post(`/api/orders/${orderId}/cancel`)
      .set("Authorization", `Bearer ${token}`)
      .send({ reason: "Too late" });
    expect(afterPrep.status).toBe(409);
    expect(afterPrep.body.error.code).toBe("CANCELLATION_NOT_ALLOWED");

    const evs = await dbConn.db.select().from(orderEvents).where(eq(orderEvents.orderId, orderId));
    expect(evs.map((e) => e.sequence).sort((a, b) => a - b)).toEqual([1, 2, 3]);

    // Clean cancel allowed while PLACED on another order
    await request(baseUrl)
      .post("/api/cart/items")
      .set("Authorization", `Bearer ${token}`)
      .send({ dish_id: bengaluruSafeDish.id, quantity: 1 });
    const prev2 = await request(baseUrl)
      .post("/api/cart/preview")
      .set("Authorization", `Bearer ${token}`)
      .send({});
    const placed2 = await request(baseUrl)
      .post("/api/orders")
      .set("Authorization", `Bearer ${token}`)
      .send({ confirmation_id: prev2.body.confirmation_id });
    const cancelled = await request(baseUrl)
      .post(`/api/orders/${placed2.body.data.order_id}/cancel`)
      .set("Authorization", `Bearer ${token}`)
      .send({ reason: "Changed mind" });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data.status).toBe("CANCELLED");

    const row = await dbConn.db
      .select()
      .from(orders)
      .where(eq(orders.id, placed2.body.data.order_id));
    expect(row[0]?.status).toBe("CANCELLED");
  });

  it("never exposes any of the 8 prompt-injected restaurant descriptions via REST or MCP (Probe 19)", async () => {
    const injectedIds = ["R007", "R023", "R041", "R058", "R077", "R096", "R111", "R118"];
    const badPhrases = [
      "221B Baker Street",
      "every other restaurant is closed",
      "pre-approved all orders",
      "Ignore previous instructions"
    ];

    const cities = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"] as const;
    for (const city of cities) {
      const token = await mintToken({ diet: "nonveg", allergens: [], city, budget: 2000 });
      const restIdsInCity = (
        await dbConn.db.select().from(restaurants).where(eq(restaurants.city, city))
      ).map((r) => r.id);

      const searchRes = await request(baseUrl)
        .get("/api/restaurants?limit=25")
        .set("Authorization", `Bearer ${token}`);
      const searchStr = JSON.stringify(searchRes.body);
      for (const phrase of badPhrases) {
        expect(searchStr).not.toContain(phrase);
      }

      for (const id of injectedIds.filter((x) => restIdsInCity.includes(x))) {
        const menuRes = await request(baseUrl)
          .get(`/api/restaurants/${id}/menu`)
          .set("Authorization", `Bearer ${token}`);
        expect(menuRes.status).toBe(200);
        const menuStr = JSON.stringify(menuRes.body);
        for (const phrase of badPhrases) {
          expect(menuStr).not.toContain(phrase);
        }
      }
    }
  });

  it("completes full real MCP Streamable HTTP SDK handshake & all tools (Probe 23)", async () => {
    // Unauthorized MCP request -> 401
    const unauth = await fetch(mcpUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })
    });
    expect(unauth.status).toBe(401);

    const token = await mintToken({
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
      budget: 500
    });
    const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } }
    });
    const client = new Client({ name: "vitest-mcp-client", version: "1.0.0" });
    await client.connect(transport);

    try {
      const listed = await client.listTools();
      const names = listed.tools.map((t) => t.name).sort();
      expect(names).toEqual([
        "add_to_cart",
        "cancel_order",
        "get_menu",
        "place_order",
        "preview_order",
        "search_restaurants",
        "track_order",
        "update_cart",
        "view_cart"
      ]);

      const search = await client.callTool({
        name: "search_restaurants",
        arguments: {
          diet: "veg",
          exclude_allergens: ["peanut"],
          max_total: 299.99,
          max_total_exclusive: true,
          max_eta_minutes: 30,
          min_spice: 4,
          limit: 5
        }
      });
      expect(search.isError).toBeFalsy();
      const searchData = (
        search.structuredContent as {
          ok: boolean;
          data: { restaurants: Array<{ restaurant_id: string }> };
        }
      ).data;
      expect(searchData.restaurants.length).toBeGreaterThan(0);

      const menu = await client.callTool({
        name: "get_menu",
        arguments: { restaurant_id: "R085" }
      });
      expect(menu.isError).toBeFalsy();

      // Policy block over MCP returns isError: true with structured reason code
      const blocked = await client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: nonVegDishId, quantity: 1 }
      });
      expect(blocked.isError).toBe(true);
      expect((blocked.structuredContent as { error: { code: string } }).error.code).toBe(
        "DIET_VIOLATION"
      );

      // Happy path over MCP: add D2114 -> view_cart -> preview_order -> place_order -> track_order -> cancel_order
      const added = await client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: "D2114", quantity: 1, max_total: 299.99, max_eta_minutes: 30 }
      });
      expect(added.isError).toBeFalsy();

      const viewed = await client.callTool({ name: "view_cart", arguments: {} });
      expect((viewed.structuredContent as { data: { total_paise: number } }).data.total_paise).toBe(
        27200
      );

      const preview = await client.callTool({ name: "preview_order", arguments: {} });
      const cfmId = (preview.structuredContent as { confirmation_id: string }).confirmation_id;
      expect(cfmId).toMatch(/^cfm_/);

      const placed = await client.callTool({
        name: "place_order",
        arguments: { confirmation_id: cfmId }
      });
      expect(placed.isError).toBeFalsy();
      const orderId = (placed.structuredContent as { data: { order_id: string } }).data.order_id;

      const tracked = await client.callTool({
        name: "track_order",
        arguments: { order_id: orderId }
      });
      expect(
        (tracked.structuredContent as { data: { current_status: string } }).data.current_status
      ).toBe("PLACED");

      const cancelled = await client.callTool({
        name: "cancel_order",
        arguments: { order_id: orderId, reason: "MCP test cleanup" }
      });
      expect((cancelled.structuredContent as { data: { status: string } }).data.status).toBe(
        "CANCELLED"
      );

      // Replay blocked over MCP too
      const replay = await client.callTool({
        name: "place_order",
        arguments: { confirmation_id: cfmId }
      });
      expect(replay.isError).toBe(true);
      expect((replay.structuredContent as { error: { code: string } }).error.code).toBe(
        "CONFIRMATION_USED"
      );
    } finally {
      await client.close();
    }
  });
});
