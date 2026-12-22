import { z } from 'zod';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { errorPayload, isAppError } from '@/lib/errors';
import * as S from '@/lib/mcp/schemas';
import {
  addToCart,
  cancelOrder,
  getMenu,
  placeOrder,
  previewOrder,
  searchRestaurants,
  trackOrder,
  viewCart,
} from '@/lib/service';

/**
 * Agent tools are a tiny interface shared by:
 *  - the web chat, where they call the service layer directly (same code as MCP tools), and
 *  - the eval / injection harness, where they call the deployed MCP endpoint with the
 *    official SDK client.
 * That keeps the agent identical in both places.
 */

export interface ToolOutcome {
  ok: boolean;
  data: unknown;
}

export interface AgentTool {
  name: string;
  description: string;
  /** JSON Schema for the arguments object. */
  parameters: Record<string, unknown>;
  execute(args: Record<string, unknown>): Promise<ToolOutcome>;
}

function toParameters(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema) as Record<string, unknown>;
  delete json.$schema;
  return json;
}

const schemas = {
  search_restaurants: z.object(S.searchRestaurantsInput),
  get_menu: z.object(S.getMenuInput),
  add_to_cart: z.object(S.addToCartInput),
  view_cart: z.object(S.emptyInput),
  preview_order: z.object(S.emptyInput),
  place_order: z.object(S.placeOrderInput),
  track_order: z.object(S.trackOrderInput),
  cancel_order: z.object(S.cancelOrderInput),
};

const descriptions: Record<string, string> = {
  search_restaurants: z
    .object(S.searchRestaurantsInput)
    .describe(
      'Search restaurants for the signed-in user. Profile diet, allergens and city are always applied; ETA is computed from the user address. Returns { restaurants: [{ id, name, cuisine, rating, eta_minutes, delivery_fee, min_order, is_open, veg, jain_friendly }] }.',
    ).description!,
  get_menu: z
    .object(S.getMenuInput)
    .describe(
      'List dishes of one restaurant that the user is allowed to order (profile diet and allergens applied). Returns { restaurant_id, restaurant_name, items: [{ id, name, description, price, veg, jain_friendly, spice_level, allergens, prep_time_minutes, available }] }.',
    ).description!,
  add_to_cart: z
    .object(S.addToCartInput)
    .describe(
      'Set the ABSOLUTE quantity of a dish in the cart (quantity 2 = make it two, 0 removes it). Enforces allergens, diet and availability in code. Returns { cart: { items, subtotal, delivery_fee, taxes, total }, warnings: [{ code, message }] }.',
    ).description!,
  view_cart: 'Show the current cart with items, subtotal, delivery_fee, taxes, total, profile budget and over_budget flag.',
  preview_order:
    'Create a single-use confirmation id (valid 10 minutes) for the current cart. Returns { confirmation_id, expires_at, items, total, warnings, blocked_reasons }. Show the preview and ask the user for an explicit yes BEFORE place_order. If warnings contains HIGH_VALUE (total above ₹2,000), ask the user to confirm the higher amount, then call preview_order again for a fresh confirmation id.',
  place_order:
    'Place the order using the confirmation_id from the latest preview_order, only after the user explicitly said yes to the preview. Errors: CONFIRMATION_REQUIRED / CONFIRMATION_INVALID / CONFIRMATION_EXPIRED / BUDGET_EXCEEDED / RESTAURANT_CLOSED / ITEM_UNAVAILABLE / ALLERGEN_BLOCKED / DIET_BLOCKED / NOT_FOUND.',
  track_order: 'Track one of the user orders. Returns { order_id, status, timeline: [{ status, at }], eta_minutes }.',
  cancel_order:
    'Cancel an order that has not left the restaurant yet (full refund). Returns { order_id, status, refund_amount }.',
};

function validArgs(schema: z.ZodType, args: Record<string, unknown>): { ok: true; value: Record<string, unknown> } | { ok: false; outcome: ToolOutcome } {
  const parsed = schema.safeParse(args ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const message = `Invalid arguments for tool: ${issue ? `${issue.path.join('.') || 'arguments'} ${issue.message}` : 'bad input'}`;
    return { ok: false, outcome: { ok: false, data: { error: { code: 'NOT_FOUND', message }, code: 'NOT_FOUND', message } } };
  }
  return { ok: true, value: parsed.data as Record<string, unknown> };
}

/** Web tools: call the service layer directly, bound to one authenticated user. */
export function createServiceTools(userId: string): AgentTool[] {
  const make = (name: keyof typeof schemas, fn: (args: any) => Promise<unknown>): AgentTool => ({
    name,
    description: descriptions[name],
    parameters: toParameters(schemas[name]),
    async execute(args) {
      const checked = validArgs(schemas[name], args);
      if (!checked.ok) return checked.outcome;
      try {
        const data = await fn(checked.value);
        return { ok: true, data };
      } catch (err) {
        if (isAppError(err)) return { ok: false, data: errorPayload(err) };
        throw err;
      }
    },
  });

  return [
    make('search_restaurants', (a) => searchRestaurants(userId, a)),
    make('get_menu', (a) => getMenu(userId, a)),
    make('add_to_cart', (a) => addToCart(userId, a)),
    make('view_cart', () => viewCart(userId)),
    make('preview_order', () => previewOrder(userId)),
    make('place_order', (a) => placeOrder(userId, a)),
    make('track_order', (a) => trackOrder(userId, a)),
    make('cancel_order', (a) => cancelOrder(userId, a)),
  ];
}

/** MCP client tools: route every call over the real Streamable-HTTP MCP endpoint. */
export async function createMcpTools(client: Client): Promise<AgentTool[]> {
  const listed = await client.listTools();
  const byName = new Map(listed.tools.map((t) => [t.name, t]));
  const names: Array<keyof typeof schemas> = [
    'search_restaurants',
    'get_menu',
    'add_to_cart',
    'view_cart',
    'preview_order',
    'place_order',
    'track_order',
    'cancel_order',
  ];

  return names.map((name) => {
    const remote = byName.get(name);
    if (!remote) throw new Error(`MCP server does not expose tool ${name}`);
    const parameters = (remote.inputSchema as Record<string, unknown>) ?? { type: 'object', properties: {} };
    return {
      name,
      description: remote.description ?? descriptions[name],
      parameters,
      async execute(args) {
        try {
          const res = await client.callTool({ name, arguments: args ?? {} });
          const content = res.content as Array<{ type: string; text?: string }> | undefined;
          const text = content?.find((c) => c.type === 'text')?.text ?? '{}';
          let data: unknown;
          try {
            data = JSON.parse(text);
          } catch {
            data = { raw: text };
          }
          return { ok: res.isError !== true, data };
        } catch (err) {
          // Transport / JSON-RPC level failure (not a tool error): surface it as a NOT_FOUND
          // payload so the agent can tell the user something went wrong.
          const message = err instanceof Error ? err.message : String(err);
          const payload = { error: { code: 'NOT_FOUND', message: `MCP call failed: ${message}` }, code: 'NOT_FOUND', message: `MCP call failed: ${message}` };
          return { ok: false, data: payload };
        }
      },
    };
  });
}
