# AGENTS.md

Operational rules for coding agents working in this repository.

## Immutable Contracts

1. Preserve canonical dataset IDs (`R001`–`R120`, `D0001`–`D3000`). Do not mutate seed JSON truth.
2. `POST /api/eval/token` must accept `{ diet, allergens, city, budget? }`, create a brand-new isolated user/profile/cart, and return `{ token }` at top level.
3. Remote Streamable HTTP MCP server lives at exactly `/mcp` with bearer token auth and exposes all 8 required tools (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`) plus documented extension `update_cart`.
4. Never trust `user_id`, price, or address overrides in tool arguments or LLM output.
5. All commerce surfaces (`REST`, `/mcp`, `Genie agent`) MUST route through `@twiggy/domain` and shared services in `apps/api/src/commerce/`.
6. `restaurants.raw_description_restricted` must NEVER be queried or exposed in public APIs, MCP tools, UI, or LLM prompts.
7. Never fabricate eval scores, seed matches, screenshots, or fake LLM replies when `LLM_API_KEY` is missing.

## Commands

- `pnpm build` — build all workspace packages
- `pnpm typecheck` — strict TypeScript checks across workspace
- `pnpm lint` — ESLint
- `pnpm db:migrate` — apply idempotent SQL migrations
- `pnpm db:seed` — validate & upsert canonical dataset
- `pnpm test` — unit tests (`tests/unit`)
- `pnpm test:integration` — PostgreSQL integration + concurrency + security tests (`tests/integration`)
- `pnpm test:mcp` — MCP Streamable HTTP SDK client contract tests (`tests/mcp`)
- `pnpm eval:security` — standalone security/policy probe suite (writes `evals/reports/latest-security.*`)
- `pnpm eval --all` — real LLM 40-intent end-to-end eval (requires `LLM_API_KEY`)
