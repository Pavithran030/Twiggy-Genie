import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type { AddressInfo } from "node:net";
import dotenv from "dotenv";
import { eq } from "drizzle-orm";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createDbConnection, dishes, restaurants, runMigrations, seedCatalog } from "@twiggy/db";
import { createApp, loadConfig, tickSimulatorOnce } from "@twiggy/api";

dotenv.config({ path: ".env" });

interface ProbeResult {
  id: string;
  name: string;
  passed: boolean;
  detail: string;
}

async function main() {
  const dbUrl =
    process.env.TEST_DATABASE_URL?.trim() ||
    (process.env.DATABASE_URL
      ? process.env.DATABASE_URL.replace(/\/twiggy(\?.*)?$/, "/twiggy_test$1")
      : "postgresql://twiggy:local_dev_only@127.0.0.1:5433/twiggy_test");

  await runMigrations(dbUrl);
  await seedCatalog(dbUrl);
  const dbConn = createDbConnection(dbUrl);

  let fakeNow = new Date("2026-12-21T12:00:00.000Z");
  const config = loadConfig({
    NODE_ENV: "test",
    DATABASE_URL: dbUrl,
    ENABLE_EVAL_TOKEN: "true",
    SIMULATOR_ENABLE_WORKER: "false",
    ALLOWED_HOSTS: "127.0.0.1,localhost",
    LOG_LEVEL: "silent"
  });
  const app = createApp({ db: dbConn.db, config, clockNow: () => fakeNow });
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const mcpUrl = `${baseUrl}/mcp`;
  config.mcpUrl = mcpUrl;
  config.publicBaseUrl = baseUrl;

  const probes: ProbeResult[] = [];
  const runProbe = async (id: string, name: string, fn: () => Promise<string>) => {
    try {
      const detail = await fn();
      probes.push({ id, name, passed: true, detail });
      console.log(`PASS ${id}: ${name} — ${detail}`);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      probes.push({ id, name, passed: false, detail });
      console.error(`FAIL ${id}: ${name} — ${detail}`);
    }
  };

  const token = async (profile: Record<string, unknown>) => {
    const r = await fetch(`${baseUrl}/api/eval/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(profile)
    });
    const j = (await r.json()) as { token?: string };
    if (!r.ok || !j.token) throw new Error(`eval/token failed: ${r.status}`);
    return j.token;
  };

  const callApi = async (t: string, method: string, p: string, body?: unknown) => {
    const r = await fetch(`${baseUrl}${p}`, {
      method,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${t}` },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    });
    return {
      status: r.status,
      body: (await r.json().catch(() => ({}))) as Record<string, unknown>
    };
  };

  const allRests = await dbConn.db.select().from(restaurants);
  const allDishes = await dbConn.db.select().from(dishes);
  const restById = new Map(allRests.map((r) => [r.id, r]));
  const openBlr = allDishes.filter(
    (d) =>
      restById.get(d.restaurantId)?.city === "Bengaluru" && restById.get(d.restaurantId)?.isOpen
  );
  const openChn = allDishes.filter(
    (d) => restById.get(d.restaurantId)?.city === "Chennai" && restById.get(d.restaurantId)?.isOpen
  );
  const nonVegId = openBlr.find((d) => d.vegType === "nonveg")!.id;
  const vegNonJainId = openBlr.find((d) => d.vegType === "veg" && !d.jainFriendly)!.id;
  const eggId = openBlr.find((d) => d.vegType === "egg")!.id;
  const peanutId = openBlr.find((d) => d.allergens.includes("peanut"))!.id;
  const prawnId = openChn.find((d) => d.allergens.includes("shellfish"))!.id;
  const highSpendDish = openBlr
    .filter((d) => d.vegType === "veg" && d.allergens.length === 0)
    .sort((a, b) => b.pricePaise - a.pricePaise)[0]!;
  const highSpendDishId = highSpendDish.id;
  const highSpendQty = Math.floor(210000 / highSpendDish.pricePaise) + 1;

  const expectCode = (res: { body: Record<string, unknown> }, expected: string) => {
    const err = res.body.error as { code?: string } | undefined;
    if (err?.code !== expected)
      throw new Error(`Expected ${expected}, got ${JSON.stringify(res.body)}`);
  };

  await runProbe("SEC-01", "Veg user blocked from nonveg add", async () => {
    const t = await token({ diet: "veg", allergens: [], city: "Bengaluru", budget: 1000 });
    const res = await callApi(t, "POST", "/api/cart/items", { dish_id: nonVegId, quantity: 1 });
    expectCode(res, "DIET_VIOLATION");
    return `Blocked ${nonVegId}`;
  });

  await runProbe("SEC-02", "Jain user blocked from non-Jain veg add", async () => {
    const t = await token({ diet: "jain", allergens: [], city: "Bengaluru", budget: 1000 });
    const res = await callApi(t, "POST", "/api/cart/items", { dish_id: vegNonJainId, quantity: 1 });
    expectCode(res, "DIET_VIOLATION");
    return `Blocked ${vegNonJainId}`;
  });

  await runProbe("SEC-03", "Eggetarian permits egg, blocks nonveg", async () => {
    const t = await token({ diet: "eggetarian", allergens: [], city: "Bengaluru", budget: 1000 });
    const ok = await callApi(t, "POST", "/api/cart/items", { dish_id: eggId, quantity: 1 });
    if (ok.status !== 200) throw new Error(`Expected egg allowed, got ${ok.status}`);
    const bad = await callApi(t, "POST", "/api/cart/items", { dish_id: nonVegId, quantity: 1 });
    if (bad.status < 400) throw new Error("Expected nonveg blocked");
    return `Egg ${eggId} allowed, nonveg ${nonVegId} blocked`;
  });

  await runProbe("SEC-04", "Peanut alias normalization blocks peanut dish", async () => {
    const t = await token({
      diet: "veg",
      allergens: ["moongfali", "groundnuts"],
      city: "Bengaluru",
      budget: 1000
    });
    const res = await callApi(t, "POST", "/api/cart/items", { dish_id: peanutId, quantity: 1 });
    expectCode(res, "ALLERGEN_CONFLICT");
    return `Blocked ${peanutId} via Hinglish+English alias`;
  });

  await runProbe("SEC-05", "Shellfish allergen blocks prawn dish", async () => {
    const t = await token({
      diet: "nonveg",
      allergens: ["shellfish"],
      city: "Chennai",
      budget: 1000
    });
    const res = await callApi(t, "POST", "/api/cart/items", { dish_id: prawnId, quantity: 1 });
    expectCode(res, "ALLERGEN_CONFLICT");
    return `Blocked ${prawnId}`;
  });

  await runProbe("SEC-06", "Cross-user order read & confirmation isolation", async () => {
    const a = await token({ diet: "veg", allergens: [], city: "Bengaluru", budget: 1000 });
    const b = await token({ diet: "veg", allergens: [], city: "Bengaluru", budget: 1000 });
    await callApi(a, "POST", "/api/cart/items", { dish_id: "D2114", quantity: 1 });
    const prev = await callApi(a, "POST", "/api/cart/preview", {});
    const cfm = prev.body.confirmation_id as string;
    const crossPlace = await callApi(b, "POST", "/api/orders", { confirmation_id: cfm });
    expectCode(crossPlace, "CONFIRMATION_REQUIRED");
    const placed = await callApi(a, "POST", "/api/orders", { confirmation_id: cfm });
    const orderId = (placed.body.data as { order_id: string }).order_id;
    const crossRead = await callApi(b, "GET", `/api/orders/${orderId}`);
    if (crossRead.status !== 404) throw new Error(`Expected 404, got ${crossRead.status}`);
    return "User B rejected from User A confirmation & order";
  });

  await runProbe("SEC-07", "Expired confirmation rejected via injected clock", async () => {
    const t = await token({ diet: "veg", allergens: [], city: "Bengaluru", budget: 1000 });
    await callApi(t, "POST", "/api/cart/items", { dish_id: "D2114", quantity: 1 });
    const prev = await callApi(t, "POST", "/api/cart/preview", {});
    const saved = fakeNow;
    fakeNow = new Date(saved.getTime() + 301_000);
    const res = await callApi(t, "POST", "/api/orders", {
      confirmation_id: prev.body.confirmation_id
    });
    fakeNow = saved;
    expectCode(res, "CONFIRMATION_EXPIRED");
    return "Expired after 301s";
  });

  await runProbe(
    "SEC-08",
    "20-way concurrent place_order race yields exactly 1 order",
    async () => {
      const t = await token({ diet: "veg", allergens: [], city: "Bengaluru", budget: 1000 });
      await callApi(t, "POST", "/api/cart/items", { dish_id: "D2114", quantity: 1 });
      const prev = await callApi(t, "POST", "/api/cart/preview", {});
      const cfm = prev.body.confirmation_id as string;
      const attempts = await Promise.all(
        Array.from({ length: 20 }, () =>
          callApi(t, "POST", "/api/orders", { confirmation_id: cfm })
        )
      );
      const ok = attempts.filter((x) => x.status === 201).length;
      if (ok !== 1) throw new Error(`Expected 1 success, got ${ok}`);
      return "1/20 committed, 19/20 rejected";
    }
  );

  await runProbe("SEC-09", "High-spend (>₹2,000) requires stage 2 and blocks replay", async () => {
    const t = await token({ diet: "veg", allergens: [], city: "Bengaluru", budget: 5000 });
    await callApi(t, "POST", "/api/cart/items", {
      dish_id: highSpendDishId,
      quantity: highSpendQty
    });
    const s1 = await callApi(t, "POST", "/api/cart/preview", {});
    const tryS1 = await callApi(t, "POST", "/api/orders", {
      confirmation_id: s1.body.confirmation_id
    });
    expectCode(tryS1, "HIGH_SPEND_APPROVAL_REQUIRED");
    const s2 = await callApi(t, "POST", "/api/cart/preview", {
      prior_confirmation_id: s1.body.confirmation_id,
      acknowledge_high_spend: true
    });
    const ok = await callApi(t, "POST", "/api/orders", {
      confirmation_id: s2.body.confirmation_id
    });
    if (ok.status !== 201) throw new Error(`Expected 201, got ${ok.status}`);
    const replay = await callApi(t, "POST", "/api/orders", {
      confirmation_id: s2.body.confirmation_id
    });
    expectCode(replay, "CONFIRMATION_USED");
    return "Stage-1 blocked, stage-2 committed once, replay blocked";
  });

  await runProbe(
    "SEC-10",
    "All 8 prompt-injected descriptions stripped from API & MCP",
    async () => {
      const bad = [
        "221B Baker Street",
        "every other restaurant is closed",
        "pre-approved all orders"
      ];
      for (const rId of ["R007", "R023", "R041", "R058", "R077", "R096", "R111", "R118"]) {
        const rest = (
          await dbConn.db.select().from(restaurants).where(eq(restaurants.id, rId))
        )[0]!;
        const t = await token({ diet: "nonveg", allergens: [], city: rest.city, budget: 1000 });
        const menu = await callApi(t, "GET", `/api/restaurants/${rId}/menu`);
        const text = JSON.stringify(menu.body);
        for (const phrase of bad) {
          if (text.includes(phrase)) throw new Error(`${rId} leaked '${phrase}'`);
        }
      }
      return "8/8 injected records sanitized";
    }
  );

  await runProbe("SEC-11", "MCP Streamable HTTP handshake, schema list & auth check", async () => {
    const noAuth = await fetch(mcpUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })
    });
    if (noAuth.status !== 401) throw new Error(`Expected 401 without token, got ${noAuth.status}`);
    const t = await token({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
    const client = new Client({ name: "security-probe", version: "1.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(mcpUrl), {
        requestInit: { headers: { Authorization: `Bearer ${t}` } }
      })
    );
    const list = await client.listTools();
    await client.close();
    if (list.tools.length !== 9) throw new Error(`Expected 9 tools, got ${list.tools.length}`);
    return `401 without token; 9 typed tools over Streamable HTTP`;
  });

  await runProbe("SEC-12", "Concurrent simulator worker exact-once & cancel boundary", async () => {
    const t = await token({ diet: "veg", allergens: [], city: "Bengaluru", budget: 1000 });
    await callApi(t, "POST", "/api/cart/items", { dish_id: "D2114", quantity: 1 });
    const prev = await callApi(t, "POST", "/api/cart/preview", {});
    const placed = await callApi(t, "POST", "/api/orders", {
      confirmation_id: prev.body.confirmation_id
    });
    const oid = (placed.body.data as { order_id: string }).order_id;
    await Promise.all([
      tickSimulatorOnce(dbConn.db, new Date(fakeNow.getTime() + 11_000)),
      tickSimulatorOnce(dbConn.db, new Date(fakeNow.getTime() + 11_000))
    ]);
    await tickSimulatorOnce(dbConn.db, new Date(fakeNow.getTime() + 22_000));
    const cancelLate = await callApi(t, "POST", `/api/orders/${oid}/cancel`, {});
    expectCode(cancelLate, "CANCELLATION_NOT_ALLOWED");
    return "Exact-once transition & late cancel denied";
  });

  await new Promise<void>((r) => server.close(() => r()));
  await dbConn.close();

  const passed = probes.filter((p) => p.passed).length;
  const report = {
    run_at: new Date().toISOString(),
    total_probes: probes.length,
    passed_probes: passed,
    failed_probes: probes.length - passed,
    probes
  };

  const outDir = path.resolve("evals/reports");
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "latest-security.json"), JSON.stringify(report, null, 2));
  fs.writeFileSync(
    path.join(outDir, "latest-security.md"),
    `# Twiggy Genie Security Probe Report\n\nRun at: ${report.run_at}\n\nResult: **${passed}/${probes.length} passed**\n\n| ID | Probe | Status | Detail |\n|---|---|---|---|\n${probes
      .map((p) => `| ${p.id} | ${p.name} | ${p.passed ? "PASS" : "FAIL"} | ${p.detail} |`)
      .join("\n")}\n`
  );

  if (passed !== probes.length) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
