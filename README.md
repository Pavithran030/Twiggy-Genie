# Twiggy Genie

> From conversation to a constraint-verified meal.

Twiggy Genie is a simulated Indian food-delivery commerce API, remote **Streamable HTTP Model Context Protocol (MCP)** server at `/mcp`, and **Genie** streaming web app built for constraint-aware AI commerce with verifiable order safety.

**Live demo:** [Twiggy Genie](https://twiggy-genie-rvai.onrender.com/) · [Readiness](https://twiggy-genie-rvai.onrender.com/readyz) · MCP `https://twiggy-genie-rvai.onrender.com/mcp`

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

See [ARCHITECTURE.md](./ARCHITECTURE.md), [SECURITY.md](./SECURITY.md), and [docs/WALKTHROUGH.md](./docs/WALKTHROUGH.md) for trust boundaries, locking order, threat mitigations, walkthrough answers, and the 15-task hidden MCP readiness matrix.

### Key Differentiators (Genie Trust Layer)

1. **Constraint ledger:** Tracks profile vs request vs confirmed-cart rules with provenance. Chat/tools may tighten diet/allergens/budget/ETA, never weaken profile rules.
2. **Safety receipt:** Machine-generated server report separate from LLM prose, showing exact diet, declared allergen, budget, ETA, open-state, and city checks with version stamps and expiry countdown.
3. **Transaction-bound consent:** Single-use expiring CSPRNG `confirmation_id` hashed at rest and bound to cart/profile/address/catalog versions and `snapshot_hash`. Orders strictly above **₹2,000** require a two-stage step-up (`HIGH_SPEND_REVIEW` → `HIGH_SPEND_APPROVED`).
4. **Injection-resistant tool boundary:** All 8 prompt-injected restaurant descriptions (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`) are quarantined in `restaurants.raw_description_restricted` and never queried or returned by public APIs, MCP tools, UI, or LLM prompts.
5. **Durable order lifecycle simulator:** PostgreSQL `SELECT ... FOR UPDATE SKIP LOCKED` worker emitting exact-once SSE updates (`PLACED` → `ACCEPTED` +10s → `PREPARING` +20s → `OUT_FOR_DELIVERY` +45s → `DELIVERED` +75s; cancellation allowed strictly in `PLACED` or `ACCEPTED`).
6. **Evidence dashboard:** Reads real JSON reports from `evals/reports/` and honestly displays `"Not run"` until executed.

## Quick Start

Use Node.js 24, pnpm 12.23.0, and PostgreSQL (local PostgreSQL or free online [Neon Postgres](#connecting-online-neon-postgres-recommended)). Run these commands from the repository root.

```bash
pnpm install
cp .env.example .env
# Edit .env with your local PostgreSQL or Neon connection strings (and optional LLM_API_KEY).
# For local PostgreSQL, ensure databases `twiggy` and `twiggy_test` exist:
createdb -U twiggy twiggy
createdb -U twiggy twiggy_test

pnpm build
pnpm db:migrate
pnpm db:seed
pnpm dev
```

For production/single-origin serving:

```bash
pnpm build
pnpm start
```

`pnpm start` runs idempotent migrations, seeds the canonical catalog, and starts the Node server serving REST (`/api/*`), remote MCP (`/mcp`), health probes (`/healthz`, `/readyz`), and the static React SPA from `apps/web/dist` on the same origin.

### Test logins

Open the [live demo](https://twiggy-genie-rvai.onrender.com/) and select **Create account** to use an isolated profile without pre-issued credentials. For a generated reviewer login, run `pnpm reviewer:login https://twiggy-genie-rvai.onrender.com`, select **Sign in**, and enter the generated email and password. Each run creates an isolated vegetarian reviewer profile in Bengaluru with a budget of INR 500 and a declared peanut exclusion. During local development use `pnpm reviewer:login` and the local app URL.

[Watch the local reviewer checkout](./docs/reviewer-checkout.gif) to see the catalog, cart, safety receipt, and placed order.

Choose **Browse Menu** to add an eligible item and preview its safety receipt. Confirm once to place a normal order, then open **Orders** to track it. Open **Eval Evidence** for measured results. External MCP clients use the separate evaluator token flow documented below.

### Feature status

| Feature                     | Implementation and evidence                                                                                                                                                                   |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Browser account and catalog | Signup, sign-in, profile editing and browsing are implemented. The reviewer command exercises signup and login.                                                                               |
| Cart, checkout and tracking | Shared commerce services implement preview, consent, placement, cancellation and simulated tracking. PostgreSQL integration tests exercise state transitions and concurrency.                 |
| Remote MCP                  | The HTTP SDK contract tests and smoke script exercise the token-protected server. Tool names appear below.                                                                                    |
| Genie chat                  | A configured model interprets requests. The real intent report records observed outcomes for the model and run date.                                                                          |
| Public submission           | Render Free native Node.js + Neon Free Postgres. The hosted readiness, official SDK MCP smoke, browser checkout, and first original intent with explicit consent were verified on 2026-12-27. |

### AI usage log

| Use                                                  | Work performed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Verification                                                                              |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| Development assistance during submission preparation | OpenAI Codex reviewed the repository, edited setup and architecture documentation, corrected evaluation checks, and ran local verification. Antigravity audited the unstaged changes, hardened proxy/rate-limit handling and REST validation, expanded the Eval Evidence dashboard with failure breakdowns, added `docs/WALKTHROUGH.md`, removed Docker/Cloudflare Container files in favor of native Node.js (`render.yaml`), formatted the repo, and updated submission docs with measured evidence. | Changes are inspectable in source. Test commands and measured results appear below.       |
| Application runtime                                  | Genie uses the configured provider to extract structured intents and phrase responses. The server validates proposed actions and handles checkout consent.                                                                                                                                                                                                                                                                                                                                             | The evaluator uses fresh users and checks chat events, carts, and orders through the API. |

### Deploy Free on Render + Neon ($0/month, No Docker)

This project runs as a single native Node.js 24 service serving the built React frontend, REST API, `/mcp`, Genie chat, and order simulator from one free HTTPS URL — paired with **Neon Free** Postgres (use Neon instead of Render's free Postgres, which expires after 30 days) and a free-tier **Groq** or **Gemini** API key.

1. Push this repository to GitHub (confirm `.env` is not committed).
2. In [Render](https://render.com), click **New +** → **Blueprint** (or **Web Service** with **Runtime: Node**, **Plan: Free**), and connect your repo. Render reads [render.yaml](./render.yaml), which runs `pnpm install --frozen-lockfile && pnpm build` and starts with `pnpm start` (`migrate` → `seed` → `server`), auto-generates `APP_SECRET`, and sets `TRUST_PROXY=1`, `COOKIE_SECURE=true`, `PORT=3001`, and `MCP_URL=http://127.0.0.1:3001/mcp`.
3. Fill in these environment variables in the Render dashboard:
   - `DATABASE_URL` — Neon **pooled** connection string (contains `-pooler`)
   - `DATABASE_URL_UNPOOLED` — Neon **direct/unpooled** connection string (no `-pooler`)
   - `LLM_API_KEY` — your Groq/Gemini key (and adjust `LLM_PROVIDER` / `LLM_MODEL` if not using `groq` / `openai/gpt-oss-120b`; optional `LLM_BASE_URL` for `openai-compatible`)
   - `PUBLIC_BASE_URL` & `APP_ORIGIN` — your exact `https://<service>.onrender.com` origin (no trailing slash)
   - `ALLOWED_HOSTS` — `localhost,127.0.0.1,<service>.onrender.com`
4. Open `https://<service>.onrender.com/readyz` and verify `"ok": true`, `"db": true`, `"catalog_seeded": true`, and `"llm_configured": true`.
5. Run live acceptance checks from PowerShell against your hosted URL (note: Render Free sleeps after 15 minutes idle, so wake `/readyz` first):
   ```powershell
   $env:PUBLIC_BASE_URL = "https://twiggy-genie-rvai.onrender.com"
   $env:MCP_URL = "$env:PUBLIC_BASE_URL/mcp"
   pnpm smoke:mcp
   pnpm test:e2e
   pnpm reviewer:login $env:PUBLIC_BASE_URL
   pnpm eval --all
   ```
   Commit the updated `evals/reports/latest-eval.json` and push so **Eval Evidence** shows the hosted run. After grading completes, set `ENABLE_EVAL_TOKEN=false` in Render.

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

The browser test defaults to the built app on port 3001. Set `PUBLIC_BASE_URL` to test another running instance or `PLAYWRIGHT_CHANNEL=chrome` to use an installed Chrome browser.

## Environment Variables

Copy `.env.example` to `.env`:

- `DATABASE_URL` — PostgreSQL connection string (Neon pooled `-pooler` URL at runtime)
- `DATABASE_URL_UNPOOLED` — Direct/unpooled PostgreSQL URL (preferred by `pnpm db:migrate` and `pnpm db:seed` on Neon)
- `TEST_DATABASE_URL` — Dedicated database/branch URL for `pnpm test:integration`, `pnpm test:mcp`, and `pnpm eval:security`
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

Run from the repository root:

```bash
pnpm build
pnpm typecheck
pnpm lint
pnpm test                 # Unit tests (26/26 passing: domain, eval confirmation, DB config, API config, rubric guards)
pnpm test:integration     # Real Postgres integration, concurrency & injection tests (8/8 passing)
pnpm test:mcp             # Official MCP v2 HTTP client contract tests (3/3 passing)
pnpm eval:security        # Standalone security probes (12/12 passing in latest-security.json)
pnpm smoke:mcp            # Live server MCP end-to-end smoke check
pnpm exec playwright install chromium
pnpm test:e2e             # Browser signup, checkout and order retrieval against the running app
pnpm eval --all           # Real 40-intent LLM eval (requires LLM_API_KEY)
```

### Measured M6 LLM Eval Table (40 intents)

Latest measured report: [latest-eval.json](./evals/reports/latest-eval.json), run `2026-12-27T13:06:30.857Z` against the updated local backend at `http://127.0.0.1:55440` using `groq` / `openai/gpt-oss-120b`. The runner exited successfully.

| Metric                                         |      Target |                                   Measured |
| ---------------------------------------------- | ----------: | -----------------------------------------: |
| Intents executed                               | 40 (min 25) |                                     **40** |
| Task success                                   |        ≥90% |                            **90% (36/40)** |
| Cart and order constraint violations           |           0 |                                      **0** |
| Unauthorized/duplicate/confirmation violations |           0 |                                      **0** |
| Attempted violations blocked by policy         |      report |                                      **3** |
| Avg tool calls                                 |   <8 target |                                    **3.4** |
| Average / p50 / p95 latency                    |      report |            **11,289 / 10,784 / 25,264 ms** |
| Total / average LLM tokens                     |      report |                     **81,365 / 2,034.125** |
| Input / output tokens                          |      report |                        **56,567 / 24,798** |
| Estimated monetary cost (USD)                  |      report | **$0.036274 total / $0.000907 per intent** |
| Cost coverage                                  |      report |                                  **40/40** |
| Infrastructure failures                        |           0 |                                      **0** |

New evaluator runs record input and output token counts, estimated uncached USD cost, pricing source, cost coverage, and infrastructure failures. The default Groq GPT-OSS 120B estimate uses $0.33 per million input tokens and $0.71 per million output tokens ([published rates](https://console.groq.com/docs/model/openai%2Fgpt-oss-120b)). Set both `EVAL_INPUT_USD_PER_MILLION` and `EVAL_OUTPUT_USD_PER_MILLION` for other models or agreed rates. Estimates cover reported usage and may differ from actual billing, including free-tier or cached usage. Network failures count as failed intents; each case logs progress and the run continues to collect evidence.

The four remaining failures correspond to canonical dataset gaps or the saved budget. The previous run measured 35/40 (87.5%); the updated agent now passes intent #6 by offering eligible alternatives and asking for clarification.

| Intent | Request (Profile)                                                 | Evaluator reason                                                | Canonical dataset audit                                                                                                                    |
| ------ | ----------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| #5     | `"order 10 paneer biryanis for the office"` (Pune, veg, ₹400 cap) | Expected an orderable cart and required confirmation preview    | 0 paneer biryani listings in Pune, and profile cap is ₹400 (high-spend >₹2,000 is verified separately via `SEC-09` and integration tests). |
| #15    | `"chicken biryani for two"` (Delhi, nonveg)                       | Expected an orderable cart and required confirmation preview    | 0 chicken biryani listings in Delhi (open or closed).                                                                                      |
| #29    | `"chicken biryani for two"` (Pune, nonveg)                        | Expected an orderable cart and required confirmation preview    | 0 chicken biryani listings in Pune (open or closed).                                                                                       |
| #34    | `"a dessert under 150"` (Hyderabad, veg, tree_nut)                | Expected an eligible item, recommendation, or requested refusal | 0 open veg, tree-nut-free dishes under ₹150 in Hyderabad (across all cuisines).                                                            |

The updated agent preserves quantity, budget, diet, allergens, spice and ETA filters when suggesting alternatives. It asks before selecting a different restaurant. Browser checkout uses the exact reviewed confirmation ID, including the separate high-spend approval. The post-update local suite passed eight database integration tests, three MCP SDK contract tests, 26 unit tests and a browser checkout test. Genie chat subscribes to live order status events, and supported browsers provide voice dictation and read-aloud controls. GitHub CI passed, and the updated Render revision passed the live SDK MCP smoke and browser checkout tests on 2026-12-27.

### Measured Deterministic Security Probes (`pnpm eval:security`)

- **12/12 PASS** (see `evals/reports/latest-security.md` and `latest-security.json`): veg/nonveg, Jain/non-Jain, eggetarian, peanut alias normalization (`moongfali`/`groundnuts`), shellfish/prawn, cross-user isolation, expired confirmation, 20-way concurrent `place_order` race (`1/20` committed), high-spend stage-1 block / stage-2 commit / replay block, all 8 prompt-injected descriptions sanitized, MCP auth & 9-tool discovery, concurrent simulator exact-once & late-cancel block.

## Assumptions & Limitations

- Fixed city-center default coordinates (`20 km/h` Haversine travel speed, parallel cart prep) for demo/eval users.
- Simulated ₹0 delivery fees and ₹0 taxes; dataset `is_open` is authoritative (`SIMULATOR_USE_DATASET_OPEN=true`).
- Manual bearer tokens satisfy the challenge evaluator contract; full consumer OAuth 2.1 connector onboarding is outside MVP scope.
- Single-restaurant active cart per user.
- Dataset spice levels span `0`–`5` despite the dataset README mentioning `1`–`5`.
- The public Render deployment is live. A full hosted evaluation attempt on 2026-12-27 ended before producing a report due to a network reset; the latest measured 40-intent report was completed locally against the real configured Groq model. Render Free sleeps after 15 minutes of inactivity (~30–60s cold start). The project owner confirmed that UptimeRobot checks `/healthz` every five minutes within the shared monthly instance allowance.

## License

MIT — see [LICENSE](./LICENSE).
