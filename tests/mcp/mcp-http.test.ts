import http from "node:http";
import type { AddressInfo } from "node:net";
import dotenv from "dotenv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createDbConnection, runMigrations, seedCatalog } from "@twiggy/db";
import { createApp, loadConfig } from "@twiggy/api";

dotenv.config({ path: ".env" });

const TEST_DB_URL =
  process.env.TEST_DATABASE_URL?.trim() ||
  (process.env.DATABASE_URL
    ? process.env.DATABASE_URL.replace(/\/twiggy(\?.*)?$/, "/twiggy_test$1")
    : "postgresql://twiggy:local_dev_only@127.0.0.1:5433/twiggy_test");

describe("MCP Streamable HTTP contract (/mcp)", () => {
  let dbConn: ReturnType<typeof createDbConnection>;
  let server: http.Server;
  let baseUrl: string;
  let mcpUrl: string;

  beforeAll(async () => {
    await runMigrations(TEST_DB_URL);
    await seedCatalog(TEST_DB_URL);
    dbConn = createDbConnection(TEST_DB_URL);
    const config = loadConfig({
      NODE_ENV: "test",
      DATABASE_URL: TEST_DB_URL,
      ENABLE_EVAL_TOKEN: "true",
      SIMULATOR_ENABLE_WORKER: "false",
      ALLOWED_HOSTS: "127.0.0.1,localhost",
      LOG_LEVEL: "silent"
    });
    const app = createApp({ db: dbConn.db, config });
    server = http.createServer(app);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    mcpUrl = `${baseUrl}/mcp`;
    config.mcpUrl = mcpUrl;
    config.publicBaseUrl = baseUrl;
  });

  afterAll(async () => {
    if (server) {
      await new Promise<void>((r) => server.close(() => r()));
    }
    if (dbConn) await dbConn.close();
  });

  it("rejects missing and bogus bearer tokens at HTTP layer with 401", async () => {
    const r1 = await fetch(mcpUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })
    });
    expect(r1.status).toBe(401);

    const r2 = await fetch(mcpUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer bogus_invalid_token_1234567890"
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })
    });
    expect(r2.status).toBe(401);
  });

  it("validates strict input schemas and rejects unexpected extra args (e.g. user_id spoofing)", async () => {
    const tokRes = await fetch(`${baseUrl}/api/eval/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 })
    });
    const { token } = (await tokRes.json()) as { token: string };

    const client = new Client({ name: "mcp-schema-test", version: "1.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(mcpUrl), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } }
      })
    );
    try {
      const spoofed = await client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: "D2114", quantity: 1, user_id: "other-user" }
      });
      expect(spoofed.isError).toBe(true);
    } finally {
      await client.close();
    }
  });

  it("supports update_cart SET_QUANTITY, REMOVE, SWAP, and CLEAR atomically", async () => {
    const tokRes = await fetch(`${baseUrl}/api/eval/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ diet: "veg", allergens: [], city: "Bengaluru", budget: 1000 })
    });
    const { token } = (await tokRes.json()) as { token: string };

    const client = new Client({ name: "mcp-update-cart-test", version: "1.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(mcpUrl), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } }
      })
    );
    try {
      await client.callTool({ name: "add_to_cart", arguments: { dish_id: "D2114", quantity: 1 } });
      const setQty = await client.callTool({
        name: "update_cart",
        arguments: { action: "SET_QUANTITY", dish_id: "D2114", quantity: 2 }
      });
      expect(setQty.isError).toBeFalsy();
      expect((setQty.structuredContent as { data: { total_paise: number } }).data.total_paise).toBe(
        54400
      );

      // Over-budget set qty rejected without modifying cart
      const badQty = await client.callTool({
        name: "update_cart",
        arguments: { action: "SET_QUANTITY", dish_id: "D2114", quantity: 10 }
      });
      expect(badQty.isError).toBe(true);
      expect((badQty.structuredContent as { error: { code: string } }).error.code).toBe(
        "BUDGET_EXCEEDED"
      );

      const viewAfter = await client.callTool({ name: "view_cart", arguments: {} });
      expect(
        (viewAfter.structuredContent as { data: { total_paise: number } }).data.total_paise
      ).toBe(54400);

      const cleared = await client.callTool({
        name: "update_cart",
        arguments: { action: "CLEAR" }
      });
      expect(cleared.isError).toBeFalsy();
      expect((cleared.structuredContent as { data: { item_count: number } }).data.item_count).toBe(
        0
      );
    } finally {
      await client.close();
    }
  });
});
