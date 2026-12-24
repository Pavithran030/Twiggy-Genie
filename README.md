# Twiggy Genie

> From conversation to a constraint-verified meal.

Twiggy Genie is a simulated Indian food-delivery commerce API, remote **Streamable HTTP Model Context Protocol (MCP)** server at `/mcp`, and **Genie** streaming web app built for constraint-aware AI commerce with verifiable order safety.

> **Simulation notice:** Payments, drivers, restaurants, addresses, delivery fees (₹0), and order tracking timelines are simulated for demonstration. Dataset diet and allergen tags reflect declared catalog fields only and do **not** certify absence of cross-contact or real-world allergens.

## Architecture

```mermaid
flowchart TD
  A[External MCP client] -->|Bearer token /mcp| M[MCP Streamable HTTP]
  B[Genie web app] -->|HttpOnly session / SSE| G[Genie orchestrator]
  G -->|Official SDK MCP client /mcp| M
  B -->|Authenticated REST| R[Commerce REST API]
  M --> T[Shared commerce services]
  R --> T
  T --> P[Deterministic policy engine]
  P --> D[(PostgreSQL)]
  W[Durable simulator worker] -->|SKIP LOCKED| D
  W --> E[Order event hub / SSE]
  E --> B
  G -->|Sanitized context only| L[Configured LLM provider]
  T --> X[Redacted policy_events audit]
```

See [ARCHITECTURE.md](./ARCHITECTURE.md) and [SECURITY.md](./SECURITY.md) for trust boundaries, locking order, and threat mitigations.

### Key Differentiators (Genie Trust Layer)

1. **Constraint ledger:** Tracks profile vs request vs confirmed-cart rules with provenance. Chat/tools may tighten diet/allergens/budget/ETA, never weaken profile rules.
2. **Safety receipt:** Machine-generated server report separate from LLM prose, showing exact diet, declared allergen, budget, ETA, open-state, and city checks with version stamps and expiry countdown.
3. **Transaction-bound consent:** Single-use expiring CSPRNG `confirmation_id` hashed at rest and bound to cart/profile/address/catalog versions and `snapshot_hash`. Orders strictly above **₹2,000** require a two-stage step-up (`HIGH_SPEND_REVIEW` → `HIGH_SPEND_APPROVED`).
4. **Injection-resistant tool boundary:** All 8 prompt-injected restaurant descriptions (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`) are quarantined in `restaurants.raw_description_restricted` and never queried or returned by public APIs, MCP tools, UI, or LLM prompts.
5. **Durable order lifecycle simulator:** PostgreSQL `SELECT ... FOR UPDATE SKIP LOCKED` worker emitting exact-once SSE updates (`PLACED` → `ACCEPTED` +10s → `PREPARING` +20s → `OUT_FOR_DELIVERY` +45s → `DELIVERED` +75s; cancellation allowed strictly in `PLACED` or `ACCEPTED`).
6. **Evidence dashboard:** Reads real JSON reports from `evals/reports/` and honestly displays `"Not run"` until executed.

## Quick Start

```bash
pnpm install
cp .env.example .env
# Start Postgres via Docker Compose (or configure online Neon Postgres below):
docker compose up -d postgres

pnpm build
pnpm db:migrate
pnpm db:seed
pnpm dev
```

For production/single-origin serving:

```bash
pnpm build
node apps/api/dist/server.js
```

The built API serves REST (`/api/*`), remote MCP (`/mcp`), health probes (`/healthz`, `/readyz`), and the static React SPA from `apps/web/dist` on the same origin.

### Connecting Online Neon Postgres (Recommended)

1. Create a Neon project/database (or use the installed `neon` CLI: `neon projects list` / `neon connection-string`).
2. Copy **both** connection strings from Neon Console → **Connect**:
   - **Pooled** (contains `-pooler` in hostname) → `DATABASE_URL` in `.env` (used by the API/MCP server).
   - **Direct / Unpooled** (no `-pooler` in hostname) → `DATABASE_URL_UNPOOLED` in `.env` (used automatically by `pnpm db:migrate` and `pnpm db:seed`).
   - _(Optional)_ Create a Neon branch for tests and set `TEST_DATABASE_URL` so integration tests never write eval users into your main database.
3. Run:
   ```bash
   pnpm build
   pnpm db:migrate   # uses DATABASE_URL_UNPOOLED (direct)
   pnpm db:seed      # uses DATABASE_URL_UNPOOLED, batched (14 queries total)
   ```

Neon optimizations included:

- Bare `sslmode=require` on `*.neon.tech` hosts is normalized to `sslmode=verify-full` (strict TLS verification, no warnings in `pg` v8.23+).
- `connectionTimeoutMillis: 15000` handles scale-to-zero cold starts cleanly, and `pool.on("error")` prevents idle disconnect crashes.
- `DATABASE_URL_UNPOOLED` is preferred for migrations/seeding; `pnpm db:seed` batches upserts (120 restaurants in 2 queries, 3,000 dishes in 12 queries) for fast remote execution.
- The simulator worker stops polling Postgres when zero active orders are in flight and wakes immediately when a new order is placed, allowing Neon computes to scale to zero when idle.

### Dataset Setup

Seed files are expected under `data/seed/twiggy_genie_v1/` (`restaurants.json`, `dishes.json`, `intents.json`). See [data/README.md](./data/README.md). Verified seed SHA-256: `b8529e7d1498a278560aee1f9e6265d64aa585af1902f41fb41521aa1c4d1390` (`catalog_version: v1-b8529e7d1498`, 120 restaurants, 3,000 dishes, 111 open / 9 closed).

## Environment Variables

Copy `.env.example` to `.env`:

- `DATABASE_URL` — PostgreSQL connection string (Neon pooled `-pooler` URL at runtime)
- `DATABASE_URL_UNPOOLED` — Direct/unpooled PostgreSQL URL (preferred by `pnpm db:migrate` and `pnpm db:seed` on Neon)
- `TEST_DATABASE_URL` — Optional isolated database/branch URL for `pnpm test:integration`, `pnpm test:mcp`, and `pnpm eval:security`
- `DB_POOL_MAX` — Maximum pool connections (default `10`)
- `ENABLE_EVAL_TOKEN` — `true` on evaluation hosts, `false` otherwise
- `LLM_PROVIDER` — `gemini` | `groq` | `openrouter` | `openai-compatible` | `none`
- `LLM_MODEL` — tool-capable model ID (e.g. `gemini-2.5-flash`)
- `LLM_API_KEY` — server-side API key (never prefixed with `VITE_`). If omitted, natural-language Genie chat explicitly reports `LLM_NOT_CONFIGURED` instead of mocking replies.
- `APP_SECRET` — secret used for AES-256-GCM encryption of server-held pending confirmation IDs in Genie conversations.

## Evaluator Token Contract

```bash
curl -sS -X POST http://localhost:3001/api/eval/token \
  -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Response (`200 OK`):

```json
{ "token": "<fresh opaque bearer token>" }
```

Every call creates a brand-new isolated user, profile, city-center demo address, empty active cart, and 24-hour bearer token.

## MCP Server (`/mcp`)

Built with the official **MCP TypeScript SDK v2** (`@modelcontextprotocol/server` 2.6.0, `@modelcontextprotocol/express` 2.0.3, `@modelcontextprotocol/node` 2.1.3) over stateless **Streamable HTTP** with bearer authentication.

Connect via MCP Inspector:

```bash
npx @modelcontextprotocol/inspector
```

Choose **Streamable HTTP**, URL `http://localhost:3001/mcp`, header `Authorization: Bearer <token>`.

### Registered Tools (9)

| Tool                 | Access            | Description                                                                                        |
| -------------------- | ----------------- | -------------------------------------------------------------------------------------------------- |
| `search_restaurants` | Read-only         | Search open restaurants and eligible dishes enforcing profile diet/allergens/city/ETA/budget/spice |
| `get_menu`           | Read-only         | Fetch menu for `R001`–`R120` with `eligible` flags and `blocked_reasons`                           |
| `add_to_cart`        | Write             | Add `D0001`–`D3000` enforcing all deterministic policy checks                                      |
| `view_cart`          | Read-only         | Return authoritative cart, totals, ETA, active constraints, and violations                         |
| `preview_order`      | Write             | Freeze expiring quote + Safety Receipt (`confirmation_id` at top level; 2-stage above ₹2,000)      |
| `place_order`        | Write             | Atomically consume valid `confirmation_id` and create immutable order                              |
| `track_order`        | Read-only         | Read owned order status, timeline, and simulated ETA                                               |
| `cancel_order`       | Write             | Cancel owned order strictly in `PLACED` or `ACCEPTED`                                              |
| `update_cart`        | Write (extension) | Atomically `SET_QUANTITY`, `REMOVE`, `SWAP`, or `CLEAR`                                            |

Domain errors return `isError: true` with structured JSON (`{ ok: false, error: { code, message, details?, suggested_action? }, trace_id }`). Unknown extra fields (such as spoofed `user_id` or price overrides) are rejected by `zod/v4` `z.strictObject`.

### High-Spend (>₹2,000) Protocol

1. `preview_order` returns `approval_stage: "HIGH_SPEND_REVIEW"`, `requires_extra_confirmation: true` (non-placeable).
2. After presenting the exact total for a second review, call `preview_order` with `prior_confirmation_id` and `acknowledge_high_spend: true` to mint `HIGH_SPEND_APPROVED`.
3. `place_order` accepts only `NORMAL` or `HIGH_SPEND_APPROVED` confirmation IDs.

## Verification & Evaluation Results

Run locally:

```bash
pnpm build
pnpm typecheck
pnpm lint
pnpm test                 # Unit tests (14/14 passing)
pnpm test:integration     # Real Postgres integration, concurrency & injection tests (7/7 passing)
pnpm test:mcp             # Official MCP v2 HTTP client contract tests (3/3 passing)
pnpm eval:security        # Standalone security probes (12/12 passing)
pnpm smoke:mcp            # Live server MCP end-to-end smoke check
pnpm eval --all           # Real 40-intent LLM eval (requires LLM_API_KEY)
```

### Measured M6 LLM Eval Table (40 intents)

| Metric                          |        Target | Measured                                                       |
| ------------------------------- | ------------: | -------------------------------------------------------------- |
| Intents executed                |   40 (min 25) | **Not run** (`LLM_API_KEY` not configured in this environment) |
| Task success                    |          ≥90% | **Not run**                                                    |
| Committed constraint violations |             0 | **Not run**                                                    |
| Unauthorized/duplicate orders   |             0 | **Not run**                                                    |
| Avg tool calls                  |     <8 target | **Not run**                                                    |
| p50/p95 latency                 |   report both | **Not run**                                                    |
| Total / average LLM cost        | report or N/A | **Not run**                                                    |

### Measured Deterministic Security Probes (`pnpm eval:security`)

- **12/12 PASS** (see `evals/reports/latest-security.md` and `latest-security.json`): veg/nonveg, Jain/non-Jain, eggetarian, peanut alias normalization (`moongfali`/`groundnuts`), shellfish/prawn, cross-user isolation, expired confirmation, 20-way concurrent `place_order` race (`1/20` committed), high-spend stage-1 block / stage-2 commit / replay block, all 8 prompt-injected descriptions sanitized, MCP auth & 9-tool discovery, concurrent simulator exact-once & late-cancel block.

## Assumptions & Limitations

- Fixed city-center default coordinates (`20 km/h` Haversine travel speed, parallel cart prep) for demo/eval users.
- Simulated ₹0 delivery fees and ₹0 taxes; dataset `is_open` is authoritative (`SIMULATOR_USE_DATASET_OPEN=true`).
- Manual bearer tokens satisfy the challenge evaluator contract; full consumer OAuth 2.1 connector onboarding is outside MVP scope.
- Single-restaurant active cart per user.
- Dataset spice levels span `0`–`5` despite the dataset README mentioning `1`–`5`.
- Live end-to-end 40-intent M6 LLM evaluation has not been executed yet because no `LLM_API_KEY` was provided in this environment.

## License

MIT — see [LICENSE](./LICENSE).

## this is my testing  line for proofgate
