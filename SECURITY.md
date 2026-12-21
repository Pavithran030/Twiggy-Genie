# SECURITY.md

## Security Model & Threat Controls

- **Authentication:** Passwords hashed with Argon2id (`@node-rs/argon2`). Web sessions, MCP tokens, and eval tokens are 256-bit CSPRNG opaque values stored only as SHA-256 digests with expiry and revocation support.
- **No Identity Spoofing:** Tool arguments reject unexpected properties (`zod/v4` `z.strictObject`). Caller identity comes strictly from the verified bearer token / session cookie.
- **Prompt Injection Defense:** The 8 catalog records containing appended instructions (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`) are quarantined in `restaurants.raw_description_restricted` and replaced by server-generated `safe_description` fields derived from structured cuisine & city columns.
- **Transactional Checkout Consent:** `preview_order` mints a 256-bit single-use expiring `confirmation_id` hashed at rest and bound to `user_id`, `cart_id`, `cart_version`, `profile_version`, `address_version`, `catalog_version`, and canonical `snapshot_hash`. Orders strictly above ₹2,000 require a second distinct stage (`HIGH_SPEND_REVIEW` → `HIGH_SPEND_APPROVED`).
- **Concurrency & Replay:** PostgreSQL row-level locking (`SELECT ... FOR UPDATE`) and unique constraints (`orders.source_cart_id`, `orders.confirmation_ref`, `order_events(order_id, sequence)`) enforce exactly-once orders and transitions.
- **Transport Hardening:** Helmet CSP headers, restricted CORS (no wildcard credentials), CSRF `Origin` checks on cookie-authenticated mutations, `hostHeaderValidation` + `originValidation` on `/mcp`, rate limits, and Pino header/secret redaction.

## Known Evaluation Caveats

- `POST /api/eval/token` is enabled only when `ENABLE_EVAL_TOKEN=true` (evaluation environment). Disable it (`ENABLE_EVAL_TOKEN=false`) in any non-evaluation deployment.
- Manual bearer tokens prove possession of a valid preview confirmation ID for external MCP clients; the server cannot observe an external client's chat UI. Genie independently enforces explicit fresh user confirmation inside its server-side state machine.
- Consumer connectors requiring full OAuth 2.1 discovery/PKCE need an authorization server mounted in front of `requireBearerAuth`.
- Dataset allergen tags reflect declared metadata only and do not certify absence of cross-contact or unlisted ingredients.
