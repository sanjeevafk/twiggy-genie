# Build Log

Honest, dated log of the build. Times are IST (UTC+5:30).

## 22 Dec 2026 — Step 0: scaffold, dataset, database schema, seed

- Git repo initialised on `main`; `.gitignore` written before anything else so `.env` was never tracked. Only `.env.example` is committed.
- Next.js 15 (App Router, TypeScript) scaffolded with Drizzle ORM + Postgres driver, MCP SDK, Vercel AI SDK (`ai`, `@ai-sdk/groq`, `@ai-sdk/google`), Zod, bcryptjs, Vitest, tsx.
- Dataset unpacked untouched under `data/raw/twiggy_genie_v1/` (120 restaurants across 6 cities, 3000 dishes, 40 intents).
- Schema written: users, profiles, sessions, mcp_tokens, restaurants, dishes, carts, cart_items, confirmations, orders, order_items, order_events, sample_intents. Two Drizzle migrations generated and applied to a local Postgres 18 cluster.
- Idempotent seeder (`npm run seed`) synthesises dish descriptions (the raw data has none), derives restaurant prep time as the mean of dish prep times, keeps injected restaurant descriptions verbatim in the DB, and creates 3 demo users.

## 22 Dec 2026 — Step 1: service layer, MCP endpoint, eval token, smoke test

- Guardrail pure functions written first: allergen keyword/text inference (e.g. "Fish Fry" with empty allergen flags is still blocked for shellfish via text scan), diet rules for veg/jain/eggetarian/nonveg, profile normalisation.
- Pricing (integer rupees; delivery fee 20 + 10×price band; 5% tax rounded; total = subtotal + delivery + tax) and geo (haversine, 20 km/h + 5 min, aliases for Bangalore / New Delhi) helpers.
- Service layer is the single source of truth: `searchRestaurants`, `getMenu`, `addToCart`, `viewCart`, `previewOrder`, `placeOrder`, `trackOrder`, `cancelOrder`. Restaurant descriptions are never emitted through tools — only a generic cuisine-style description on dishes.
- Confirmation-id design: opaque UUID rows bound to (user, cart fingerprint, stage, TTL 600s, single use). Re-preview after a HIGH_VALUE warning issues a fresh stage-2 confirmation; placing with the stage-1 id returns CONFIRMATION_REQUIRED.
- Stateless MCP endpoint at `POST /mcp` using `WebStandardStreamableHTTPServerTransport` (no session id, JSON responses, fresh server per request, Bearer token per request, 401 JSON-RPC on missing/unknown token, 405 on GET). Eight tools registered with typed Zod input + output schemas. `/api/mcp` kept as an alias.
- REST helpers for the web app added: `/api/health`, `/api/eval/token`, `/api/auth/*`, `/api/restaurants`, `/api/cart`, `/api/orders`.
- `scripts/mcp-smoke.ts` runs the official MCP SDK client through initialize → tools/list → search → menu → add → view → preview → place → track → replay (rejected) → cancel. Passed locally against the dev server.

Next: deploy the skeleton, then the LLM adapter, agent loop, chat UI, guardrail tests, injection test and eval.
