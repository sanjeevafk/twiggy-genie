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

## 22 Dec 2026 — Step 2: deployed skeleton goes live

- Render Postgres (free, Oregon) provisioned via the Render API; external access allowlisted; Drizzle migrations applied and `npm run seed` run against it (120 restaurants, 3000 dishes, 40 intents, 3 demo users).
- Render web service `twiggy-genie-hdl3.onrender.com` created with build `npm ci --include=dev && npm run build` and start `npm start` (reads `$PORT`). First deploy failed because `npm ci` skipped devDependencies while `NODE_ENV=production`; fixed by moving the build flag into the command and removing the env var.
- Live checks: `GET /api/health` → `{ok:true,restaurants:120}`, `POST /api/eval/token` mints a fresh user, and `SMOKE_BASE_URL=https://twiggy-genie-hdl3.onrender.com npm run mcp:smoke` passed end to end against the deployed `/mcp` (401 without token, 405 on GET, 8 tools with schemas, search → menu → add → view → preview → place → track → replay rejected → cancel refund).
- Known limitation recorded at the time: Render's free Postgres expires 2027-01-21, before the 31 Jan deadline, so a longer-lived free Postgres is still needed (tracked in OPEN QUESTIONS).

## 22 Dec 2026 — Step 3: LLM adapter, agent loop, chat API and web UI

- `src/lib/llm.ts`: dependency-free OpenAI-compatible chat-completions client with providers `groq`, `gemini`, `meta` (Meta Muse) and generic `openai-compatible`; retries on 429/5xx/network, per-call timeout, safe tool-call normalisation, optional `reasoning_effort`.
- Provider research notes: the available Groq and Gemini keys returned auth errors, and a free Pollinations trial was rate-limited to one reply per 45 s. The working model found was Meta Muse (`muse-ember-1.1` at `https://api.meta.ai/v1`), which supports OpenAI-style tool calling; because it is a reasoning model it needs ~2000–3000 completion tokens even for short answers.
- `src/lib/agent.ts`: provider-agnostic agent loop over a small `AgentTool` interface, running tool calls sequentially and emitting NDJSON events (`step`, `tool_call`, `tool_result`, `usage`, `text`, `done`). Same loop is used by the web chat (service-layer tools) and by the eval / injection harness (official MCP SDK client tools).
- `src/lib/agent-tools.ts`: 8 tools exposed to the model with JSON Schemas generated from the same Zod input schemas as the MCP server. For MCP mode it lists tools from the server and calls them over Streamable HTTP.
- `src/lib/prompt.ts`: system prompt covering tool-only facts, allergy/diet refusals, final-total budgets, preview → explicit yes → place flow, the HIGH_VALUE re-confirmation flow, clarifying questions and untrusted-data handling.
- Conversations (full LLM message history including tool results) persisted in a new `conversations` table so the confirmation id from a preview survives across turns and cold starts; migration `0002` applied locally and to Render.
- `/api/chat` streams NDJSON; `src/app/page.tsx` restores cart, orders and profile server-side; `src/components/Workspace.tsx` renders chat with a collapsible guardrailed-tool trace, live cart with budget bar and warnings, and orders with timeline and cancel button. `/login` has sign-in/sign-up and three one-click demo profiles. Typography uses system serif/sans stacks (no external font fetch).
- Fixed a prompt bug found in a probe: after a user "yes", the model re-previewed (creating a new id) before placing; the prompt now says to call `place_order` directly with the latest confirmation id.
- Verified locally: "chicken biryani for two" → search → menu → add ×2 → preview ₹515 → asked for confirmation; "Yes, please go ahead." → `place_order` → order placed, chat showed real order id/ETA/total. `npm run build` passes.
