import assert from "node:assert/strict";
import dotenv from "dotenv";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

dotenv.config({ path: ".env" });

const BASE_URL = process.env.PUBLIC_BASE_URL ?? "http://localhost:3001";
const MCP_URL = process.env.MCP_URL ?? `${BASE_URL}/mcp`;

async function main() {
  const tokRes = await fetch(`${BASE_URL}/api/eval/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
      budget: 500
    })
  });
  assert.equal(tokRes.status, 200, "POST /api/eval/token must return 200");
  const { token } = (await tokRes.json()) as { token: string };
  assert.ok(token, "token must be present");

  const client = new Client({ name: "twiggy-smoke-mcp", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(MCP_URL), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } }
    })
  );

  try {
    const tools = await client.listTools();
    const names = tools.tools.map((tool) => tool.name).sort();
    console.log("Tools:", names.join(", "));
    assert.deepEqual(names, [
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
        max_eta_minutes: 30,
        min_spice: 4
      }
    });
    assert.ok(!search.isError, "search_restaurants should succeed");
    const menu = await client.callTool({ name: "get_menu", arguments: { restaurant_id: "R085" } });
    assert.ok(!menu.isError, "get_menu R085 should succeed");

    const add = await client.callTool({
      name: "add_to_cart",
      arguments: { dish_id: "D2114", quantity: 1, max_total: 299.99, max_eta_minutes: 30 }
    });
    assert.ok(!add.isError, "add_to_cart D2114 should succeed");

    const preview = await client.callTool({ name: "preview_order", arguments: {} });
    assert.ok(!preview.isError, "preview_order should succeed");
    const cfmId = (preview.structuredContent as { confirmation_id: string }).confirmation_id;
    assert.ok(cfmId, "confirmation_id must be returned top-level");

    const placed = await client.callTool({
      name: "place_order",
      arguments: { confirmation_id: cfmId }
    });
    assert.ok(!placed.isError, "place_order should succeed");
    const orderId = (placed.structuredContent as { data: { order_id: string } }).data.order_id;

    const tracked = await client.callTool({
      name: "track_order",
      arguments: { order_id: orderId }
    });
    assert.ok(!tracked.isError, "track_order should succeed");

    const cancelled = await client.callTool({
      name: "cancel_order",
      arguments: { order_id: orderId, reason: "Smoke test cleanup" }
    });
    assert.ok(!cancelled.isError, "cancel_order should succeed");
    console.log("MCP smoke test PASSED for order", orderId);
  } finally {
    await client.close();
  }
}

main().catch((err) => {
  console.error("MCP smoke test FAILED:", err);
  process.exit(1);
});
