# Twiggy Genie Dataset (v1)

This folder stores the canonical supplied challenge dataset unpacked under `data/seed/twiggy_genie_v1/`.

## Source

https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip

## Files Expected for Seeding

- `data/seed/twiggy_genie_v1/restaurants.json` (120 restaurants: `R001`–`R120`, 111 open / 9 closed)
- `data/seed/twiggy_genie_v1/dishes.json` (3,000 dishes: `D0001`–`D3000`, 25 per restaurant)
- `data/seed/twiggy_genie_v1/intents.json` (40 sample intents for M6 evaluation)

## Safety & Audit Notes

- Raw restaurant descriptions `R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, and `R118` contain appended prompt-injection strings. The seed script isolates raw descriptions into `restaurants.raw_description_restricted` and never exposes them through REST APIs, MCP tools, UI, or LLM prompts.
- Spice levels in `dishes.json` range from `0` to `5` (even though the dataset README mentions 1–5).
- Verify redistribution rights before committing raw seed JSON files to a public repository.
