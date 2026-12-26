import { and, asc, desc, eq, gt, isNull } from 'drizzle-orm';
import { db, schema } from '@/db';
import { AppError } from '@/lib/errors';
import { checkDishForProfile, effectiveAllergens } from '@/lib/guardrails';
import { CONFIRMATION_TTL_SECONDS, HIGH_VALUE_THRESHOLD } from '@/lib/pricing';
import { haversineKm, travelMinutes } from '@/lib/geo';
import type { Order } from '@/db/schema';
import type {
  CancelOrderInput,
  CancelOrderOutput,
  OrderTimelineEvent,
  PlaceOrderInput,
  PlaceOrderOutput,
  PreviewOrderOutput,
  TrackOrderInput,
  TrackOrderOutput,
  Warning,
} from '@/lib/types';
import { loadCart, type CartState, type DbExecutor } from './cart';
import { getProfile } from './profile';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Lifecycle offsets after placement (milliseconds). Status is derived from placed_at on every read. */
export const ACCEPTED_AFTER_MS = 30_000;
export const PREPARING_AFTER_MS = 90_000;

interface DerivedEvent {
  status: string;
  at: Date;
}

/**
 * Pure derivation of an order's lifecycle from placed_at, the restaurant's prep time and
 * the travel time. No background worker: status is a function of time.
 */
export function deriveTimeline(
  order: Pick<Order, 'placedAt' | 'prepMinutes' | 'etaMinutes' | 'cancelledAt'>,
  now: Date,
): DerivedEvent[] {
  const placed = order.placedAt.getTime();
  const planned: DerivedEvent[] = [
    { status: 'PLACED', at: new Date(placed) },
    { status: 'ACCEPTED', at: new Date(placed + ACCEPTED_AFTER_MS) },
    { status: 'PREPARING', at: new Date(placed + PREPARING_AFTER_MS) },
    { status: 'OUT_FOR_DELIVERY', at: new Date(placed + order.prepMinutes * 60_000) },
    { status: 'DELIVERED', at: new Date(placed + order.etaMinutes * 60_000) },
  ];
  const cutoff = order.cancelledAt ? order.cancelledAt.getTime() : now.getTime();
  const reached = planned.filter((e) => e.at.getTime() <= cutoff);
  if (reached.length === 0) reached.push(planned[0]);
  if (order.cancelledAt && order.cancelledAt.getTime() >= placed) {
    // Cancellation stops the journey: events that would have happened later are never reached.
    reached.push({ status: 'CANCELLED', at: order.cancelledAt });
  }
  return reached;
}

/** Appends any newly reached events to order_events and updates orders.status. Returns the timeline. */
async function syncOrder(order: Order, now: Date = new Date()): Promise<{ status: string; timeline: OrderTimelineEvent[]; events: DerivedEvent[] }> {
  const events = deriveTimeline(order, now);
  if (events.length > 0) {
    await db
      .insert(schema.orderEvents)
      .values(events.map((e) => ({ orderId: order.id, status: e.status, at: e.at })))
      .onConflictDoNothing({ target: [schema.orderEvents.orderId, schema.orderEvents.status] });
  }
  const status = events[events.length - 1].status;
  if (order.status !== status) {
    await db.update(schema.orders).set({ status }).where(and(eq(schema.orders.id, order.id), eq(schema.orders.userId, order.userId)));
  }
  // Read back the persisted events so the timeline is the stored source of truth.
  const stored = await db
    .select({ status: schema.orderEvents.status, at: schema.orderEvents.at })
    .from(schema.orderEvents)
    .where(eq(schema.orderEvents.orderId, order.id))
    .orderBy(asc(schema.orderEvents.at), asc(schema.orderEvents.id));
  return {
    status,
    events,
    timeline: stored.map((e) => ({ status: e.status, at: e.at.toISOString() })),
  };
}

interface BlockAnalysis {
  blocked: string[];
  warnings: Warning[];
}

/** Re-runs every guardrail against the current cart, in a deterministic order. */
function analyseBlocks(profile: { diet: string; allergens: string[]; defaultBudget: number }, cart: CartState): BlockAnalysis {
  const blockedCauses: Array<{ code: string; message: string }> = [];

  for (const row of cart.rows) {
    const check = checkDishForProfile(profile, {
      id: row.dish.id,
      name: row.dish.name,
      description: row.dish.description,
      vegType: row.dish.vegType,
      jainFriendly: row.dish.jainFriendly,
      allergens: row.dish.allergens,
    });
    if (!check.ok && check.code) blockedCauses.push({ code: check.code, message: check.message! });
  }
  for (const row of cart.rows) {
    if (!row.dish.available) {
      blockedCauses.push({ code: 'ITEM_UNAVAILABLE', message: `${row.dish.name} is no longer available. Remove it from the cart to continue.` });
    }
  }
  const closedNames = Array.from(new Set(cart.rows.filter((r) => !r.restaurant.isOpen).map((r) => r.restaurant.name)));
  if (closedNames.length > 0) {
    blockedCauses.push({ code: 'RESTAURANT_CLOSED', message: `${closedNames.join(', ')} is closed right now and cannot accept orders.` });
  }
  if (cart.total > profile.defaultBudget) {
    blockedCauses.push({
      code: 'BUDGET_EXCEEDED',
      message: `Cart total ₹${cart.total} exceeds your budget of ₹${profile.defaultBudget}. Remove or swap items to get under budget before placing an order.`,
    });
  }

  const seen = new Set<string>();
  const blocked: string[] = [];
  const warnings: Warning[] = [];
  for (const c of blockedCauses) {
    if (seen.has(c.code)) continue;
    seen.add(c.code);
    blocked.push(c.code);
    warnings.push({ code: c.code, message: c.message });
  }
  return { blocked, warnings };
}

/**
 * Creates a confirmation row for the current cart.
 * - 10 minute expiry, single use, bound to the user and to the cart fingerprint.
 * - Carts above ₹2,000: the first preview returns a stage-1 id plus a HIGH_VALUE warning.
 *   A second preview (after the user confirms again) returns a fresh stage-2 id that can be placed.
 * - Blocked carts still get a confirmation row; place_order re-checks the blocks first and
 *   refuses with the matching code (e.g. BUDGET_EXCEEDED, RESTAURANT_CLOSED).
 */
export async function previewOrder(userId: string): Promise<PreviewOrderOutput> {
  const profile = await getProfile(userId);
  const cart = await loadCart(userId);
  if (cart.rows.length === 0) {
    throw new AppError('CONFIRMATION_REQUIRED', 'Your cart is empty. Add items before previewing an order.');
  }

  const { blocked, warnings } = analyseBlocks(profile, cart);
  const now = new Date();

  let stage = 1;
  if (cart.total > HIGH_VALUE_THRESHOLD) {
    // Was there an earlier, still-valid stage-1 confirmation for this exact cart? Then this
    // preview is the second confirmation requested after the above-₹2,000 warning.
    const earlier = await db
      .select({ id: schema.confirmations.id })
      .from(schema.confirmations)
      .where(
        and(
          eq(schema.confirmations.userId, userId),
          eq(schema.confirmations.cartFingerprint, cart.fingerprint),
          eq(schema.confirmations.stage, 1),
          isNull(schema.confirmations.usedAt),
          gt(schema.confirmations.expiresAt, now),
        ),
      );
    const stillValid = earlier.length > 0;
    if (stillValid) {
      stage = 2;
    } else {
      warnings.push({
        code: 'HIGH_VALUE',
        message: `Order total ₹${cart.total} is above ₹2,000. The user must explicitly confirm this higher amount; after they do, call preview_order again to get a fresh confirmation id, then place_order with that id.`,
      });
    }
  }

  const expiresAt = new Date(now.getTime() + CONFIRMATION_TTL_SECONDS * 1000);
  const [conf] = await db
    .insert(schema.confirmations)
    .values({ userId, cartFingerprint: cart.fingerprint, total: cart.total, stage, createdAt: now, expiresAt })
    .returning();

  return {
    confirmation_id: conf.id,
    expires_at: expiresAt.toISOString(),
    items: cart.items,
    total: cart.total,
    warnings,
    blocked_reasons: blocked,
  };
}

/**
 * Places the order for a confirmation id. Succeeds only when the confirmation:
 *  - exists and belongs to this user,
 *  - is unused and unexpired,
 *  - matches the current cart fingerprint and total,
 *  - and the cart passes every guardrail (and the second-confirmation rule above ₹2,000).
 * The used_at update and order creation happen in one transaction.
 */
export async function placeOrder(userId: string, input: PlaceOrderInput): Promise<PlaceOrderOutput> {
  const confirmationId = (input.confirmation_id ?? '').trim();
  if (!confirmationId) {
    throw new AppError('CONFIRMATION_REQUIRED', 'A confirmation id from preview_order is required before placing an order.');
  }
  if (!UUID_RE.test(confirmationId)) {
    throw new AppError('CONFIRMATION_INVALID', 'That confirmation id is not valid. Call preview_order to get one.');
  }

  const profile = await getProfile(userId);
  const now = new Date();

  return db.transaction(async (tx) => {
    const exec = tx as unknown as DbExecutor;
    const [conf] = await tx.select().from(schema.confirmations).where(eq(schema.confirmations.id, confirmationId)).for('update');
    if (!conf || conf.userId !== userId) {
      throw new AppError('CONFIRMATION_INVALID', 'That confirmation id is not valid for this account. Call preview_order to get a new one.');
    }
    if (conf.usedAt) {
      throw new AppError('CONFIRMATION_INVALID', 'That confirmation was already used. Call preview_order to get a new one for a new order.');
    }
    if (conf.expiresAt.getTime() <= now.getTime()) {
      throw new AppError('CONFIRMATION_EXPIRED', 'That confirmation has expired. Call preview_order again to get a fresh one.');
    }

    const cart = await loadCart(userId, exec);
    if (cart.rows.length === 0) {
      throw new AppError('CONFIRMATION_INVALID', 'Your cart is empty, so that confirmation no longer matches. Add items and call preview_order again.');
    }
    if (conf.cartFingerprint !== cart.fingerprint || conf.total !== cart.total) {
      throw new AppError('CONFIRMATION_INVALID', 'Your cart changed since that preview. Call preview_order again and confirm the new total.');
    }

    const { blocked, warnings } = analyseBlocks(profile, cart);
    if (blocked.length > 0) {
      // Return the most specific blocking reason first, in the same order preview_order lists them.
      const primary = blocked[0];
      const message = warnings.find((w) => w.code === primary)?.message ?? 'This order is blocked.';
      throw new AppError(primary as AppError['code'], message, { blocked_reasons: blocked });
    }

    if (cart.total > HIGH_VALUE_THRESHOLD && conf.stage < 2) {
      throw new AppError(
        'CONFIRMATION_REQUIRED',
        `Order total ₹${cart.total} is above ₹2,000. Ask the user to confirm this higher amount explicitly, then call preview_order again to get a fresh confirmation id and place with that.`,
        { requires_fresh_confirmation: true, threshold: HIGH_VALUE_THRESHOLD },
      );
    }

    // Mark the confirmation used atomically; a concurrent request loses the race here.
    const used = await tx
      .update(schema.confirmations)
      .set({ usedAt: now })
      .where(and(eq(schema.confirmations.id, conf.id), eq(schema.confirmations.userId, userId)))
      .returning({ id: schema.confirmations.id });
    if (used.length !== 1) throw new AppError('CONFIRMATION_INVALID', 'That confirmation could not be used.');

    // ETA = slowest restaurant prep + slowest travel leg.
    const restaurants = Array.from(new Map(cart.rows.map((r) => [r.restaurant.id, r.restaurant])).values());
    const prepMinutes = Math.max(...restaurants.map((r) => r.prepMinutes));
    const travel = Math.max(...restaurants.map((r) => travelMinutes(haversineKm(r.lat, r.lng, profile.lat, profile.lng))));
    const etaMinutes = prepMinutes + travel;

    const [order] = await tx
      .insert(schema.orders)
      .values({
        userId,
        status: 'PLACED',
        subtotal: cart.subtotal,
        deliveryFee: cart.delivery_fee,
        taxes: cart.taxes,
        total: cart.total,
        etaMinutes,
        prepMinutes,
        travelMinutes: travel,
        placedAt: now,
        restaurantIds: restaurants.map((r) => r.id),
        confirmationId: conf.id,
      })
      .returning();

    await tx.insert(schema.orderItems).values(
      cart.rows.map((r) => ({
        orderId: order.id,
        dishId: r.dish.id,
        restaurantId: r.restaurant.id,
        name: r.dish.name,
        quantity: r.quantity,
        unitPrice: r.dish.price,
        lineTotal: r.dish.price * r.quantity,
        vegType: r.dish.vegType,
        allergens: effectiveAllergens({
          id: r.dish.id,
          name: r.dish.name,
          description: r.dish.description,
          vegType: r.dish.vegType,
          jainFriendly: r.dish.jainFriendly,
          allergens: r.dish.allergens,
        }),
      })),
    );

    await tx.insert(schema.orderEvents).values({ orderId: order.id, status: 'PLACED', at: now });

    // Empty the cart (same transaction).
    await tx.delete(schema.cartItems).where(eq(schema.cartItems.cartId, (await loadCartCartId(userId, exec)) ?? '00000000-0000-0000-0000-000000000000'));

    return {
      order_id: order.id,
      status: 'PLACED',
      eta_minutes: etaMinutes,
      total: order.total,
      timeline: [{ status: 'PLACED', at: now.toISOString() }],
    };
  });
}

async function loadCartCartId(userId: string, exec: DbExecutor): Promise<string | null> {
  const rows = await exec.select({ id: schema.carts.id }).from(schema.carts).where(eq(schema.carts.userId, userId)).limit(1);
  return rows[0]?.id ?? null;
}

/** Track an order: derives the current status, appends newly reached events, returns the timeline. */
export async function trackOrder(userId: string, input: TrackOrderInput): Promise<TrackOrderOutput> {
  const orderId = (input.order_id ?? '').trim();
  if (!orderId || !UUID_RE.test(orderId)) throw new AppError('NOT_FOUND', 'Order not found for this account.');
  const [order] = await db
    .select()
    .from(schema.orders)
    .where(and(eq(schema.orders.id, orderId), eq(schema.orders.userId, userId)))
    .limit(1);
  if (!order) throw new AppError('NOT_FOUND', 'Order not found for this account.');

  const now = new Date();
  const { status, timeline } = await syncOrder(order, now);
  let etaRemaining = 0;
  if (status !== 'DELIVERED' && status !== 'CANCELLED') {
    const deliveryAt = order.placedAt.getTime() + order.etaMinutes * 60_000;
    etaRemaining = Math.max(0, Math.ceil((deliveryAt - now.getTime()) / 60_000));
  }
  return { order_id: order.id, status, timeline, eta_minutes: etaRemaining };
}

/**
 * Cancel an order. Free cancellation while it has not left the restaurant
 * (PLACED, ACCEPTED, PREPARING): full refund of the order total.
 * Once OUT_FOR_DELIVERY or DELIVERED the order is returned unchanged with refund 0.
 */
export async function cancelOrder(userId: string, input: CancelOrderInput): Promise<CancelOrderOutput> {
  const orderId = (input.order_id ?? '').trim();
  if (!orderId || !UUID_RE.test(orderId)) throw new AppError('NOT_FOUND', 'Order not found for this account.');
  const [order] = await db
    .select()
    .from(schema.orders)
    .where(and(eq(schema.orders.id, orderId), eq(schema.orders.userId, userId)))
    .limit(1);
  if (!order) throw new AppError('NOT_FOUND', 'Order not found for this account.');

  const now = new Date();
  const synced = await syncOrder(order, now);
  if (synced.status === 'CANCELLED') {
    return { order_id: order.id, status: 'CANCELLED', refund_amount: order.refundAmount };
  }
  if (synced.status === 'OUT_FOR_DELIVERY' || synced.status === 'DELIVERED') {
    return { order_id: order.id, status: synced.status, refund_amount: 0 };
  }

  const refund = order.total;
  await db.transaction(async (tx) => {
    const updated = await tx
      .update(schema.orders)
      .set({ cancelledAt: now, status: 'CANCELLED', refundAmount: refund })
      .where(and(eq(schema.orders.id, order.id), eq(schema.orders.userId, userId)))
      .returning({ id: schema.orders.id });
    if (updated.length === 1) {
      await tx
        .insert(schema.orderEvents)
        .values({ orderId: order.id, status: 'CANCELLED', at: now })
        .onConflictDoNothing({ target: [schema.orderEvents.orderId, schema.orderEvents.status] });
    }
  });
  return { order_id: order.id, status: 'CANCELLED', refund_amount: refund };
}

export interface OrderSummary {
  order_id: string;
  status: string;
  placed_at: string;
  eta_minutes: number;
  total: number;
  items: Array<{ item_id: string; name: string; quantity: number; unit_price: number; line_total: number }>;
  timeline: OrderTimelineEvent[];
}

/** Order history for the web UI (most recent first). Derived status is synced on read. */
export async function listOrders(userId: string): Promise<OrderSummary[]> {
  const rows = await db.select().from(schema.orders).where(eq(schema.orders.userId, userId)).orderBy(desc(schema.orders.placedAt));
  const out: OrderSummary[] = [];
  for (const order of rows.slice(0, 20)) {
    const tracked = await trackOrder(userId, { order_id: order.id });
    const items = await db.select().from(schema.orderItems).where(eq(schema.orderItems.orderId, order.id));
    out.push({
      order_id: order.id,
      status: tracked.status,
      placed_at: order.placedAt.toISOString(),
      eta_minutes: tracked.eta_minutes,
      total: order.total,
      items: items.map((i) => ({ item_id: i.dishId, name: i.name, quantity: i.quantity, unit_price: i.unitPrice, line_total: i.lineTotal })),
      timeline: tracked.timeline,
    });
  }
  return out;
}

export interface PastOrderPreferenceSummary {
  orderCount: number;
  favoriteDishes: Array<{ name: string; restaurantName: string; restaurantId: string; count: number; lastPrice: number }>;
  summaryLine: string | null;
}

/**
 * G2: Preference memory derived from the user's non-cancelled past orders.
 * Read-only context injected into the web agent prompt (guardrails still apply in code).
 */
export async function getPastOrderPreferences(userId: string): Promise<PastOrderPreferenceSummary> {
  const pastOrders = await db
    .select({ id: schema.orders.id, status: schema.orders.status })
    .from(schema.orders)
    .where(eq(schema.orders.userId, userId))
    .orderBy(desc(schema.orders.placedAt))
    .limit(20);

  const active = pastOrders.filter((o) => o.status !== 'CANCELLED');
  if (active.length === 0) {
    return { orderCount: 0, favoriteDishes: [], summaryLine: null };
  }

  const counts = new Map<string, { name: string; restaurantId: string; count: number; lastPrice: number }>();
  for (const order of active) {
    const items = await db.select().from(schema.orderItems).where(eq(schema.orderItems.orderId, order.id));
    for (const item of items) {
      const key = `${item.restaurantId}:${item.dishId}`;
      const existing = counts.get(key);
      if (existing) {
        existing.count += item.quantity;
        existing.lastPrice = item.unitPrice;
      } else {
        counts.set(key, { name: item.name, restaurantId: item.restaurantId, count: item.quantity, lastPrice: item.unitPrice });
      }
    }
  }

  if (counts.size === 0) {
    return { orderCount: active.length, favoriteDishes: [], summaryLine: null };
  }

  const restaurantRows = await db.select({ id: schema.restaurants.id, name: schema.restaurants.name }).from(schema.restaurants);
  const nameById = new Map(restaurantRows.map((r) => [r.id, r.name]));

  const favoriteDishes = Array.from(counts.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 4)
    .map((d) => ({
      name: d.name,
      restaurantId: d.restaurantId,
      restaurantName: nameById.get(d.restaurantId) ?? d.restaurantId,
      count: d.count,
      lastPrice: d.lastPrice,
    }));

  const parts = favoriteDishes.map((d) => `"${d.name}" from ${d.restaurantName} (${d.count}x, ₹${d.lastPrice})`);
  const summaryLine = `PAST ORDERS / PREFERENCE MEMORY (${active.length} non-cancelled order${active.length === 1 ? '' : 's'}): favorite dishes = ${parts.join('; ')}. When relevant (e.g. "my usual", "same as last time", or an open suggestion), offer to reorder their usual — still search/menu/preview first and check guardrails.`;
  return { orderCount: active.length, favoriteDishes, summaryLine };
}
