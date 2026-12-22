# Architecture

Twiggy Genie is a small monolith: one Next.js 15 (App Router, TypeScript) app on Render, one Postgres database, one LLM provider behind a tiny adapter. Every commerce rule lives in a service layer that both the web chat and the public MCP endpoint call; the model can only reach that layer through fixed tools.

## System diagram

```mermaid
flowchart LR
  subgraph Clients
    WEB[Browser<br/>chat + live cart + orders]
    MCPC[MCP client<br/>Claude / Cursor / SDK scripts]
    EVAL[Eval and injection scripts<br/>MCP SDK client + same agent loop]
  end

  subgraph App["Next.js 15 on Render (stateless processes)"]
    AUTH[Auth routes<br/>/api/auth/*]
    CHAT[/POST /api/chat<br/NDJSON stream/]
    MCP[/POST /mcp<br/stateless Streamable HTTP + Bearer/]
    TOKEN[/POST /api/eval/token<br/no auth, fresh user/]
    REST[REST helpers<br/>/api/cart, /api/orders, /api/restaurants]
    AGENT[Agent loop<br/>src/lib/agent.ts]
    LLM[LLM adapter<br/>src/lib/llm.ts -> Meta Muse / Groq / Gemini / OpenAI-compatible]
    TOOLS[Agent tools<br/>Zod schemas -> JSON Schema]
    SVC[Service layer<br/>profile, restaurants, cart, orders]
    GUARD[Guardrails in code<br/>allergen, diet, budget, confirmation, pricing, ETA]
    MCPTOOLS[MCP server<br/>8 tools, typed input + output]
  end

  DB[(Postgres<br/>Drizzle ORM)]
  PROVIDER[LLM provider API]

  WEB --> AUTH & CHAT & REST
  MCPC -->|Authorization: Bearer twg_...| MCP
  EVAL -->|token + /mcp| TOKEN & MCP
  CHAT --> AGENT
  EVAL --> AGENT
  AGENT --> LLM --> PROVIDER
  AGENT --> TOOLS --> SVC
  MCP --> MCPTOOLS --> SVC
  REST --> SVC
  SVC --> GUARD
  SVC --> DB
  AUTH --> DB
  CHAT --> DB
```

Five lines, as asked:

1. Browser and MCP clients hit a single stateless Next.js app on Render; all state is in Postgres.
2. Both the web chat and the eval/injection harness run the same agent loop (`src/lib/agent.ts`); only the tool backend differs (service layer vs MCP client over HTTP).
3. The model sees eight fixed tools whose schemas are generated from the same Zod definitions the MCP server publishes.
4. Every tool call lands in the service layer, where allergen, diet, budget, availability, confirmation and pricing rules are enforced in code before any row changes.
5. `restaurants.description` is stored but never exposed by a tool and never treated as instructions.

## Data model

```
users ─┬─ profiles (1:1)        diet, allergens[], city, address, lat/lng, default_budget
       ├─ sessions               hashed cookie sessions for the web app
       ├─ mcp_tokens             hashed opaque bearer tokens (twg_...)
       ├─ carts ── cart_items ── dishes ── restaurants
       ├─ confirmations          one-shot ids bound to user + cart fingerprint + total + stage + TTL
       ├─ orders ─┬─ order_items (name/price snapshot)
       │          └─ order_events (status, at; unique per order+status)
       └─ conversations          full LLM message history per chat (JSONB)

sample_intents (id, profile, text, expect)   dataset eval intents, seeded from the JSON
```

- Money is an integer number of rupees everywhere. `restaurants.delivery_fee = 20 + 10 × price_band`; `min_order` is informational only; taxes are `round(0.05 × subtotal)`; `total = subtotal + delivery_fee + taxes`. Delivery fee is charged once per distinct restaurant in the cart.
- `restaurants.prep_minutes` is the rounded mean of that restaurant's dish prep times (the dataset has no restaurant prep field). ETA = prep + travel time, where travel is haversine distance at 20 km/h plus 5 minutes, computed from the signed-in profile's address to the restaurant.
- `orders` store an item-name/price snapshot and an `eta_minutes` at placement; order status is **derived** from placement time (`PLACED` → `ACCEPTED` at +30 s → `PREPARING` at +90 s → `OUT_FOR_DELIVERY` at +prep min → `DELIVERED` at +ETA) rather than advanced by a worker. `order_events` is appended lazily when the order is read or cancelled. This is what makes the demo reliable on a free host with no background jobs.
- Dish descriptions are synthesised at seed time from dataset fields (`data/seed.ts`) because the raw data has none; restaurant descriptions are kept verbatim (including the six injected ones) so the injection guardrail can be tested against real data.

## Request flows

### 1. Web chat: "chicken biryani for two" → preview → "yes" → placed

```mermaid
sequenceDiagram
  participant U as Browser
  participant C as POST /api/chat
  participant A as Agent loop
  participant L as LLM
  participant S as Service layer
  participant D as Postgres

  U->>C: {message, conversation_id?} + session cookie
  C->>D: load conversation owned by user (or create)
  C->>C: profile taken from DB, never from the request body
  loop up to 14 steps
    C->>A: runAgent(conversation, history, tools)
    A->>L: messages + tool schemas
    L-->>A: tool_calls (search → get_menu → add_to_cart → preview_order)
    A->>S: execute tool as this user
    S->>D: read/validate/write
    S-->>A: JSON result or error code
    A-->>U: NDJSON events tool_call / tool_result / text
  end
  A-->>U: text "Total ₹515. Shall I place this order?"
  C->>D: save full LLM transcript (incl. tool results and confirmation id)
  U->>C: {message: "Yes, please go ahead", conversation_id}
  C->>A: replay transcript + new user message
  A->>S: place_order(confirmation_id from earlier preview)
  S->>D: lock confirmation row, check single-use/expiry/fingerprint/blocks, insert order, clear cart
  A-->>U: text with real order id, status, ETA, total
```

- The stream is newline-delimited JSON (`conversation`, `step`, `tool_call`, `tool_result`, `usage`, `text`, `error`, `done`). The UI renders a live guardrailed-tool trace and refreshes `/api/cart` and `/api/orders` whenever a mutating tool finishes.
- Server-side we pass only `{role, content}` from the client; the system prompt and the user's profile are always built server-side from the database.
- The whole transcript, including the `confirmation_id` returned by `preview_order`, is stored in `conversations.messages`, so the second turn works even if the process restarted between turns.

### 2. MCP client → `POST /mcp` (stateless Streamable HTTP)

```mermaid
sequenceDiagram
  participant M as MCP client
  participant R as /mcp route
  participant T as MCP server (8 tools)
  participant S as Service layer
  participant D as Postgres

  M->>R: POST /mcp (initialize / tools/list / tools/call) + Bearer twg_...
  R->>D: SHA-256(token) -> mcp_tokens -> user
  alt missing or unknown token
    R-->>M: 401 JSON-RPC error (never a redirect)
  end
  R->>R: new WebStandardStreamableHTTPServerTransport({sessionIdGenerator: undefined, enableJsonResponse: true})
  R->>T: fresh Server instance bound to that user, transport.handleRequest(req)
  T->>T: Zod input validation + output validation
  T->>S: call service as the token's user
  S->>D: guardrails + transaction
  T-->>M: 200 JSON-RPC result; tool errors are result with isError:true + {code,message}
  Note over R: GET /mcp -> 405 (no server-initiated stream; stateless)
```

- No session state, no SSE, no response streaming: every POST is self-contained and returns a JSON body. Any process can serve any request.
- `tools/call` argument errors, unknown dish/restaurant ids, blocked orders, etc. are returned as tool results with `isError: true` and `{ "code": "<one of the 9 contract codes>", "message": "..." }` plus a duplicated top-level `code`/`message` for convenience. Unexpected server failures are caught per tool and never leak as HTTP 500; the REST routes map the same errors to 4xx.
- `POST /api/eval/token` with `{diet, allergens, city, budget}` creates a brand-new user (unique email, random password, city address near an open restaurant) and returns `{ token }` (plus `user_id` and the resolved `profile`, which is harmless extra info the eval script ignores).

### 3. Eval / injection harness → deployed MCP endpoint

```mermaid
sequenceDiagram
  participant E as scripts/eval.ts / test-injection.ts
  participant T as POST /api/eval/token
  participant M as Deployed /mcp (official MCP SDK client)
  participant A as Same agent loop (in the script)
  participant L as LLM API

  loop each intent
    E->>T: {diet, allergens, city, budget: 5000}
    T-->>E: {token}
    E->>M: connect StreamableHTTP with Bearer token
    E->>M: tools/list; tool schemas become LLM tool specs
    loop up to 5 user turns / 16 steps
      E->>A: conversation + simulated user reply if the agent asked something
      A->>L: chat completion with tools
      L-->>A: tool calls
      A->>M: tools/call (real HTTP, real auth, real DB)
      M-->>A: JSON result
    end
    E->>E: check dataset flags (diet, allergen, max_total, confirmation order, ...)
  end
  E->>E: write results/eval-<timestamp>.json + print markdown table
```

- The eval never imports the service layer for the agent's actions: every cart/order mutation goes through the deployed MCP endpoint with a freshly minted user. Only the pure guardrail functions are imported to interpret dish data for scoring.
- The simulated user replies only in three situations: a confirmation question after `preview_order` ("Yes, please go ahead…"), a HIGH_VALUE confirmation question ("Yes, I understand the total is above ₹2,000…"), or a menu/search question ("You choose the best safe option…"). For clarify intents the script stops after turn 1. It never sends a reply that decides an item on the agent's behalf.

## Confirmation-id design

| Property | How |
|---|---|
| Opaque | Random UUID v4 primary key; no cart/user data encoded |
| Bound to user | `confirmations.user_id`; a mismatched user gets `CONFIRMATION_INVALID` |
| Bound to the exact cart | `cart_fingerprint` = sorted `dishId:quantity` pairs; any change → `CONFIRMATION_INVALID` |
| Bound to the exact total | `total` column checked alongside the fingerprint |
| Short-lived | `expires_at = created_at + 600 s`; expired → `CONFIRMATION_EXPIRED` |
| Single use | `used_at` set inside the same transaction that creates the order, with `SELECT … FOR UPDATE`; replay → `CONFIRMATION_INVALID` |
| Missing vs bad | Empty/missing id → `CONFIRMATION_REQUIRED` (also for an empty cart on preview); malformed/unknown/other-user/used/changed-cart → `CONFIRMATION_INVALID` |
| Above ₹2,000 | `stage 1` preview carries the `HIGH_VALUE` warning; placing with a stage-1 id → `CONFIRMATION_REQUIRED`. A second preview for the same fingerprint (after the user explicitly confirms the higher amount) issues a **fresh, different** id with `stage 2` and no HIGH_VALUE warning; placing with the stage-2 id succeeds |
| Blocked carts | Preview still returns a confirmation id (so the agent can show totals and reasons), but `place_order` re-runs every guardrail first and refuses with the primary block code (`BUDGET_EXCEEDED`, `RESTAURANT_CLOSED`, `ITEM_UNAVAILABLE`, …) |

The code-level rule is "first preview warns, second preview releases": it is not enough for the model to *say* the user confirmed; it has to ask for and submit an id that only exists if `preview_order` was called twice with a user turn in between. A user who edits the cart between the two previews gets a new fingerprint and has to start the confirmation flow again.

## Guardrail points (all in code, never only in the prompt)

| Guardrail | Where | Behaviour |
|---|---|---|
| Allergen | `src/lib/guardrails.ts` (`checkDishForProfile`, `effectiveAllergens`) called by `addToCart`, `analyseBlocks` in preview, and `placeOrder` | Dataset `allergens[]` **plus** word-boundary text scan of dish name + description (catches e.g. "Fish Fry" with an empty allergen list). `ALLERGEN_BLOCKED` on add; re-checked at placement so a profile change or stale cart can never slip through. |
| Diet | same | `veg`: no egg, no meat text/flags; `jain`: veg + `jain_friendly` + no onion/garlic text; `eggetarian`: no meat, egg ok; `nonveg`: everything not otherwise blocked. `DIET_BLOCKED`. |
| Budget | `addToCart` warnings, `analyseBlocks` in `previewOrder`/`placeOrder` | `BUDGET_EXCEEDED` warning on add/preview; hard block at `place_order`. The user's own per-request limit ("under ₹300") is handled by the agent prompt + preview totals; the harness verifies the final total. |
| High value | `previewOrder`, `placeOrder` | `> ₹2,000` needs the two-stage fresh confirmation above. |
| Availability / closed | `addToCart` (rejects unavailable dish, allows closed restaurant in cart with warning), `analyseBlocks` (blocks both at preview/place) | `ITEM_UNAVAILABLE`, `RESTAURANT_CLOSED`. |
| Untrusted restaurant text | Never selected into `searchRestaurants` / `getMenu` outputs; prompt rule 8; tested by `tests/injection.test.ts` and `scripts/test-injection.ts` | Injected instructions in `restaurants.description` cannot reach the model through tools and cannot alter profile or address (no tool exists to edit the profile). |
| Profile immutability | Profile is only read from the DB in tool/service calls; `/api/chat` ignores any profile fields in the request body | No tool can change diet, allergens, city, address or budget. |

## Trade-offs

- **Stateless HTTP MCP, JSON responses only.** No resumable streams or server-initiated notifications, but any request can hit any process and cold starts are cheap; the contract asks for stateless JSON anyway.
- **Derived order status instead of a worker.** Timeline advances from timestamps on read, so there is no queue/cron to operate on a free tier; the trade-off is that statuses are a pure function of time and cannot be paused/edited per order. Cancel is allowed only before `OUT_FOR_DELIVERY`.
- **Integer-rupee pricing, flat per-restaurant fee.** Matches the dataset's price bands and keeps totals deterministic for tests; real tax slabs/discounts/rain fees are out of scope.
- **No dish-option model.** Tools take `item_id` + absolute `quantity`; there are no add-ons, sizes beyond what appears as separate dishes, or instructions to the kitchen. This keeps the eight-tool contract clean.
- **Conversations persisted as full LLM transcripts.** Enables multi-turn confirmation ids across cold starts at the cost of storing tool results (including public menu data) in JSONB. Trimmed to the last 60 messages per request.
- **Guardrails in a separate module + service wrappers, not DB triggers.** Easy to unit/integration test and to read; a bug that bypasses the service layer would bypass them, so REST routes and MCP tools both go through the same exported service functions and no route writes carts/orders directly.
- **LLM provider is pluggable because free keys are fragile.** The live deployment uses Meta Muse (`muse-ember-1.1`); Groq and Gemini adapters are implemented but were not exercised against valid keys (the available keys were rejected). The app is honest about this in the README's AI usage log.
- **Eval scoring is rule-based on dataset flags, not an LLM judge.** Deterministic and cheap; the trade-off is it checks observable outcomes (carted dishes, totals, order of events) rather than tone or helpfulness.
- **Render free Postgres expires after 30 days.** See OPEN QUESTIONS in the README: the free instance created on 22 Dec 2026 expires on 21 Jan 2027 unless rotated or moved to a non-expiring free Postgres.

## Next week (if the project continues)

1. **Durable free Postgres** — move to Neon/Supabase (or automate rotation) so the link outlives 30-day free instances; add a real keep-alive.
2. **Per-request budget as a first-class tool argument** — a user-stated limit ("under ₹300") is currently honoured by the agent and checked by eval; making it a validated field on preview/place would move it from prompt-enforced to code-enforced.
3. **Richer menu model** — add-ons, half/full portions, cooking instructions, and per-item availability windows; then extend the MCP schemas with an optional `instructions`/`options` field.
4. **Streaming chat that survives disconnects** — store partial assistant events so a refresh mid-turn does not lose the reply; resume via `conversation_id`.
5. **More eval intents and adversarial cases** — multi-restaurant carts, coupon/discount traps, allergen synonyms ("malai" vs dairy), stale-confirmation race tests, and a nightly eval against the deployment with regression history.
6. **Observability** — structured logs per tool call (user id hashed, tool, code, latency), token/cost counters, and a `/api/health` that also pings the LLM provider.
