# ARCHITECTURE.md

## Overview

Twiggy Genie uses a TypeScript monorepo (`pnpm` workspaces) with one unified API/MCP/agent backend (`@twiggy/api`), shared contracts (`@twiggy/contracts`), pure deterministic domain/policy logic (`@twiggy/domain`), Drizzle ORM + PostgreSQL (`@twiggy/db`), and a React 19 + Vite + Tailwind v4 SPA (`@twiggy/web`).

## Trust Boundaries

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

The LLM provider NEVER sees bearer tokens, password hashes, raw restaurant descriptions, emails, or other users' data, and NEVER receives `place_order` as a callable tool.

## Money, ETA & Simulator Assumptions

- Internal money uses safe integer **paise**; API accepts INR rupees and explicitly converts.
- Simulated baseline: item subtotal = payable total (`₹0` delivery fee and `₹0` taxes).
- Haversine distance computed in radians; travel time = `ceil(distanceKm / 20 * 60)` minutes; cart ETA = `max(item prep_minutes) + travelMinutes`.
- Open status uses canonical dataset `is_open` (`SIMULATOR_USE_DATASET_OPEN=true`).
- Order lifecycle accelerated demo schedule: `PLACED` (t0) → `ACCEPTED` (+10s) → `PREPARING` (+20s) → `OUT_FOR_DELIVERY` (+45s) → `DELIVERED` (+75s). Cancellation allowed strictly in `PLACED` or `ACCEPTED`.

## Database & Locking Invariants

- Unique partial index enforces one `ACTIVE` cart per user and one default address per user.
- Lock order (`profiles` → `addresses` → `carts` → `restaurants` → `dishes` → `checkout_previews`) prevents deadlocks and serializes concurrent user checkouts.
- `checkout_previews` binds `snapshot_hash` across items, unit prices, catalog version, profile version, address version, open status, and constraints.
- Simulator worker queries due orders via `SELECT ... FOR UPDATE SKIP LOCKED` with unique `(order_id, sequence)` on `order_events`.
