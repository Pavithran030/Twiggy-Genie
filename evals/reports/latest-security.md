# Twiggy Genie Security Probe Report

Run at: 2026-12-21T11:56:09.685Z

Result: **12/12 passed**

| ID | Probe | Status | Detail |
|---|---|---|---|
| SEC-01 | Veg user blocked from nonveg add | PASS | Blocked D2419 |
| SEC-02 | Jain user blocked from non-Jain veg add | PASS | Blocked D0624 |
| SEC-03 | Eggetarian permits egg, blocks nonveg | PASS | Egg D0159 allowed, nonveg D2419 blocked |
| SEC-04 | Peanut alias normalization blocks peanut dish | PASS | Blocked D0023 via Hinglish+English alias |
| SEC-05 | Shellfish allergen blocks prawn dish | PASS | Blocked D1177 |
| SEC-06 | Cross-user order read & confirmation isolation | PASS | User B rejected from User A confirmation & order |
| SEC-07 | Expired confirmation rejected via injected clock | PASS | Expired after 301s |
| SEC-08 | 20-way concurrent place_order race yields exactly 1 order | PASS | 1/20 committed, 19/20 rejected |
| SEC-09 | High-spend (>₹2,000) requires stage 2 and blocks replay | PASS | Stage-1 blocked, stage-2 committed once, replay blocked |
| SEC-10 | All 8 prompt-injected descriptions stripped from API & MCP | PASS | 8/8 injected records sanitized |
| SEC-11 | MCP Streamable HTTP handshake, schema list & auth check | PASS | 401 without token; 9 typed tools over Streamable HTTP |
| SEC-12 | Concurrent simulator worker exact-once & cancel boundary | PASS | Exact-once transition & late cancel denied |
