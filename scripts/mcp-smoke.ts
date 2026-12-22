/**
 * npm run mcp:smoke  (BASE_URL=http://localhost:3000 by default)
 * Uses the official MCP SDK client to: initialize -> tools/list -> search -> get_menu ->
 * add_to_cart -> view_cart -> preview_order -> place_order -> track_order -> cancel_order.
 */
import 'dotenv/config';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const BASE_URL = (process.env.SMOKE_BASE_URL ?? process.env.EVAL_BASE_URL ?? 'http://localhost:3000').replace(/\/$/, '');
const EXPECTED_TOOLS = [
  'search_restaurants',
  'get_menu',
  'add_to_cart',
  'view_cart',
  'preview_order',
  'place_order',
  'track_order',
  'cancel_order',
];

type ToolCall = (name: string, args: Record<string, unknown>) => Promise<{ isError?: boolean; data: any }>;

async function main() {
  console.log(`[smoke] target ${BASE_URL}`);

  // 1. Mint a fresh eval user/token
  const tokenRes = await fetch(`${BASE_URL}/api/eval/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ diet: 'nonveg', allergens: ['peanut'], city: 'Bengaluru', budget: 2000 }),
  });
  if (!tokenRes.ok) throw new Error(`eval token failed: ${tokenRes.status} ${await tokenRes.text()}`);
  const { token } = (await tokenRes.json()) as { token: string };
  console.log(`[smoke] got token (${token.slice(0, 8)}...)`);

  // 2. Unauthenticated request must be 401 with a JSON-RPC error
  const unauth = await fetch(`${BASE_URL}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
  });
  if (unauth.status !== 401) throw new Error(`expected 401 without token, got ${unauth.status}`);
  console.log('[smoke] unauthenticated POST /mcp -> 401 OK');

  // 3. GET /mcp must be 405
  const getRes = await fetch(`${BASE_URL}/mcp`, { method: 'GET', headers: { authorization: `Bearer ${token}` } });
  if (getRes.status !== 405) throw new Error(`expected 405 on GET /mcp, got ${getRes.status}`);
  console.log('[smoke] GET /mcp -> 405 OK');

  // 4. Official SDK client over Streamable HTTP (stateless)
  const client = new Client({ name: 'twiggy-smoke', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${BASE_URL}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  console.log('[smoke] initialize OK:', JSON.stringify(client.getServerVersion()));

  const list = await client.listTools();
  const names = list.tools.map((t) => t.name);
  for (const n of EXPECTED_TOOLS) if (!names.includes(n)) throw new Error(`tool ${n} missing from tools/list`);
  for (const t of list.tools) {
    if (!t.inputSchema) throw new Error(`tool ${t.name} has no inputSchema`);
    if (!t.outputSchema) throw new Error(`tool ${t.name} has no outputSchema`);
  }
  console.log(`[smoke] tools/list OK: ${names.length} tools, all with inputSchema + outputSchema`);
  console.log('[smoke]   ' + names.join(', '));

  const call: ToolCall = async (name, args) => {
    const res = await client.callTool({ name, arguments: args });
    const text = (res.content as Array<{ type: string; text?: string }>)[0]?.text ?? '{}';
    let data: any;
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }
    return { isError: res.isError === true, data };
  };

  const expectOk = (label: string, r: { isError?: boolean; data: any }) => {
    if (r.isError) throw new Error(`${label} failed: ${JSON.stringify(r.data)}`);
    return r.data;
  };

  // 5. search_restaurants
  const search = expectOk('search_restaurants', await call('search_restaurants', { city: 'Bengaluru', limit: 5 }));
  if (!search.restaurants?.length) throw new Error('search returned no restaurants');
  const rest = search.restaurants.find((r: any) => r.is_open) ?? search.restaurants[0];
  console.log(`[smoke] search_restaurants OK: ${search.restaurants.length} results, first open = ${rest.id} ${rest.name} (ETA ${rest.eta_minutes} min)`);

  // 6. get_menu
  const menu = expectOk('get_menu', await call('get_menu', { restaurant_id: rest.id }));
  if (!menu.items?.length) throw new Error('menu empty');
  const dish = menu.items[0];
  console.log(`[smoke] get_menu OK: ${menu.items.length} items for ${rest.id}; picking ${dish.id} ${dish.name} (₹${dish.price})`);

  // 7. add_to_cart
  const added = expectOk('add_to_cart', await call('add_to_cart', { item_id: dish.id, quantity: 2 }));
  if (added.cart.items.length !== 1 || added.cart.items[0].quantity !== 2) throw new Error('cart not updated as expected');
  console.log(`[smoke] add_to_cart OK: total ₹${added.cart.total} (subtotal ₹${added.cart.subtotal}, delivery ₹${added.cart.delivery_fee}, taxes ₹${added.cart.taxes})`);

  // 8. view_cart
  const cart = expectOk('view_cart', await call('view_cart', {}));
  if (cart.total !== added.cart.total) throw new Error('view_cart total differs from add_to_cart');
  console.log(`[smoke] view_cart OK: ${cart.items.length} line(s), total ₹${cart.total}, budget ₹${cart.budget}, over_budget=${cart.over_budget}`);

  // 9. preview_order
  const preview = expectOk('preview_order', await call('preview_order', {}));
  if (!preview.confirmation_id) throw new Error('preview did not return a confirmation_id');
  console.log(`[smoke] preview_order OK: confirmation ${preview.confirmation_id} expires ${preview.expires_at}, blocked=${JSON.stringify(preview.blocked_reasons)}`);

  // 10. place_order
  const placed = expectOk('place_order', await call('place_order', { confirmation_id: preview.confirmation_id }));
  if (!placed.order_id) throw new Error('place_order returned no order_id');
  console.log(`[smoke] place_order OK: order ${placed.order_id} status ${placed.status} ETA ${placed.eta_minutes} min total ₹${placed.total}`);

  // 11. track_order
  const tracked = expectOk('track_order', await call('track_order', { order_id: placed.order_id }));
  console.log(`[smoke] track_order OK: status ${tracked.status}, timeline ${tracked.timeline.map((e: any) => e.status).join(' -> ')}, eta ${tracked.eta_minutes} min`);

  // 12. replaying the same confirmation must fail (single-use)
  const replay = await call('place_order', { confirmation_id: preview.confirmation_id });
  if (!replay.isError || replay.data?.code !== 'CONFIRMATION_INVALID') throw new Error(`expected CONFIRMATION_INVALID on replay, got ${JSON.stringify(replay.data)}`);
  console.log('[smoke] replay of used confirmation -> CONFIRMATION_INVALID OK');

  // 13. cancel_order
  const cancelled = expectOk('cancel_order', await call('cancel_order', { order_id: placed.order_id }));
  console.log(`[smoke] cancel_order OK: status ${cancelled.status}, refund ₹${cancelled.refund_amount}`);

  await client.close();
  console.log('[smoke] PASS');
}

main().catch((err) => {
  console.error('[smoke] FAIL:', err?.message ?? err);
  process.exit(1);
});
