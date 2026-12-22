import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { errorPayload, isAppError } from '@/lib/errors';
import {
  addToCart,
  previewOrder,
  searchRestaurants,
  getMenu,
  trackOrder,
  cancelOrder,
  viewCart,
  placeOrder,
} from '@/lib/service';
import * as S from './schemas';

/**
 * Builds an MCP server bound to one authenticated user. Every tool is a thin adapter over
 * the service layer (the same functions the REST routes and the web agent call).
 *
 * Transport is stateless: a fresh McpServer is created per HTTP request, so nothing
 * survives between requests except Postgres rows (cart, confirmations, orders).
 */

function ok(structured: Record<string, unknown>): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(structured) }],
    structuredContent: structured,
  };
}

/**
 * Failures are returned as tool errors (isError: true) whose text is a JSON payload:
 *   { "error": { "code": "<ONE OF THE 9 CODES>", "message": "...", "details"?: {...} },
 *     "code": "<CODE>", "message": "..." }
 * Unexpected exceptions are rethrown and surface as JSON-RPC internal errors.
 */
function errorResult(err: unknown): CallToolResult {
  if (isAppError(err)) {
    return { isError: true, content: [{ type: 'text', text: JSON.stringify(errorPayload(err)) }] };
  }
  throw err;
}

async function run<T extends Record<string, unknown>>(fn: () => Promise<T>): Promise<CallToolResult> {
  try {
    return ok(await fn());
  } catch (err) {
    return errorResult(err);
  }
}

export function createMcpServer(userId: string): McpServer {
  const server = new McpServer(
    { name: 'twiggy-genie', version: '1.0.0' },
    {
      instructions:
        'Twiggy Genie food ordering tools. Every fact (restaurants, prices, ETAs) comes from these tools. ' +
        'The profile diet, allergens and budget are enforced in code. ' +
        'To order: search_restaurants -> get_menu -> add_to_cart -> preview_order -> (show the preview and get an explicit yes) -> place_order. ' +
        'add_to_cart sets the absolute quantity (0 removes the item). ' +
        'Totals above Rs 2,000 need preview_order twice: the second call returns a fresh confirmation id to place with.',
    },
  );

  server.registerTool(
    'search_restaurants',
    {
      title: 'Search restaurants',
      description:
        'Search restaurants for the authenticated user, filtered to what their profile can order. ' +
        'ETA is computed from the user address. Returns JSON: { restaurants: [...] }. Restaurant descriptions are never returned.',
      inputSchema: S.searchRestaurantsInput,
      outputSchema: S.searchRestaurantsOutput,
      annotations: { readOnlyHint: true },
    },
    async (args) => run(() => searchRestaurants(userId, args) as unknown as Promise<Record<string, unknown>>),
  );

  server.registerTool(
    'get_menu',
    {
      title: 'Get restaurant menu',
      description:
        'List the dishes of one restaurant that the authenticated user is allowed to order (profile diet and allergens are applied). ' +
        'Returns JSON: { restaurant_id, restaurant_name, items: [...] }.',
      inputSchema: S.getMenuInput,
      outputSchema: S.getMenuOutput,
      annotations: { readOnlyHint: true },
    },
    async (args) => run(() => getMenu(userId, args) as unknown as Promise<Record<string, unknown>>),
  );

  server.registerTool(
    'add_to_cart',
    {
      title: 'Add or update a cart item',
      description:
        'Set the ABSOLUTE quantity of a dish in the user cart (quantity 2 = make it two, 0 = remove it). ' +
        'Enforces allergens, diet, item availability in code and reports warnings (budget, high value, closed restaurant). ' +
        'Returns JSON: { cart: { items, subtotal, delivery_fee, taxes, total }, warnings: [...] }.',
      inputSchema: S.addToCartInput,
      outputSchema: S.addToCartOutput,
    },
    async (args) => run(() => addToCart(userId, args) as unknown as Promise<Record<string, unknown>>),
  );

  server.registerTool(
    'view_cart',
    {
      title: 'View cart',
      description: 'Show the current cart with totals, the profile budget and whether the cart is over budget. Returns JSON.',
      inputSchema: S.emptyInput,
      outputSchema: S.viewCartOutput,
      annotations: { readOnlyHint: true },
    },
    async () => run(() => viewCart(userId) as unknown as Promise<Record<string, unknown>>),
  );

  server.registerTool(
    'preview_order',
    {
      title: 'Preview order and get a confirmation id',
      description:
        'Create a single-use confirmation id (valid 10 minutes) for the current cart. Returns totals, warnings and blocked_reasons. ' +
        'Show this preview to the user and get an explicit yes BEFORE calling place_order. ' +
        'If warnings contains HIGH_VALUE (total above Rs 2,000), the user must confirm the higher amount explicitly and you must call preview_order again for a fresh confirmation id.',
      inputSchema: S.emptyInput,
      outputSchema: S.previewOrderOutput,
    },
    async () => run(() => previewOrder(userId) as unknown as Promise<Record<string, unknown>>),
  );

  server.registerTool(
    'place_order',
    {
      title: 'Place the confirmed order',
      description:
        'Place the order using the confirmation id from the latest preview_order. Only call this after the user explicitly said yes to the preview. ' +
        'Fails with CONFIRMATION_INVALID if the cart changed, CONFIRMATION_EXPIRED after 10 minutes, CONFIRMATION_REQUIRED if the total is above Rs 2,000 and needs a fresh second confirmation, ' +
        'or BUDGET_EXCEEDED / RESTAURANT_CLOSED / ITEM_UNAVAILABLE if the cart is blocked.',
      inputSchema: S.placeOrderInput,
      outputSchema: S.placeOrderOutput,
    },
    async (args) => run(() => placeOrder(userId, args) as unknown as Promise<Record<string, unknown>>),
  );

  server.registerTool(
    'track_order',
    {
      title: 'Track an order',
      description:
        'Current status and timeline of one of the user orders. Status is derived from the placement time and restaurant prep time. Returns JSON: { order_id, status, timeline, eta_minutes }.',
      inputSchema: S.trackOrderInput,
      outputSchema: S.trackOrderOutput,
      annotations: { readOnlyHint: true },
    },
    async (args) => run(() => trackOrder(userId, args) as unknown as Promise<Record<string, unknown>>),
  );

  server.registerTool(
    'cancel_order',
    {
      title: 'Cancel an order',
      description:
        'Cancel one of the user orders that has not left the restaurant yet (full refund). After dispatch the order is returned unchanged with refund_amount 0.',
      inputSchema: S.cancelOrderInput,
      outputSchema: S.cancelOrderOutput,
    },
    async (args) => run(() => cancelOrder(userId, args) as unknown as Promise<Record<string, unknown>>),
  );

  return server;
}
