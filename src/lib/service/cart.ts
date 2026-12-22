import { and, eq, inArray, sql } from 'drizzle-orm';
import { db, schema } from '@/db';
import { AppError } from '@/lib/errors';
import { checkDishForProfile } from '@/lib/guardrails';
import { cartTotals, HIGH_VALUE_THRESHOLD } from '@/lib/pricing';
import type { Dish, Restaurant } from '@/db/schema';
import type { AddToCartInput, AddToCartOutput, CartLine, CartSummary, ViewCartOutput, Warning } from '@/lib/types';
import { getProfile, type UserProfile } from './profile';

export interface CartRow {
  dish: Dish;
  restaurant: Restaurant;
  quantity: number;
}

export interface CartState extends CartSummary {
  rows: CartRow[];
  fingerprint: string;
}

/** Accepts either the root client or a transaction so callers stay atomic. */
export type DbExecutor = Pick<typeof db, 'select' | 'insert' | 'update' | 'delete'>;

async function ensureCart(userId: string, exec: DbExecutor = db): Promise<string> {
  const existing = await exec.select({ id: schema.carts.id }).from(schema.carts).where(eq(schema.carts.userId, userId)).limit(1);
  if (existing[0]) return existing[0].id;
  const [created] = await exec.insert(schema.carts).values({ userId }).onConflictDoNothing().returning({ id: schema.carts.id });
  if (created) return created.id;
  const again = await exec.select({ id: schema.carts.id }).from(schema.carts).where(eq(schema.carts.userId, userId)).limit(1);
  return again[0].id;
}

/**
 * Cart fingerprint: sorted "dishId:quantity" pairs. Any change to items or quantities
 * changes the fingerprint, which invalidates earlier confirmations.
 */
export function fingerprintOfLines(lines: Array<{ item_id: string; quantity: number }>): string {
  return [...lines]
    .filter((l) => l.quantity > 0)
    .sort((a, b) => a.item_id.localeCompare(b.item_id))
    .map((l) => `${l.item_id}:${l.quantity}`)
    .join('|');
}

export function cartTotalsFromRows(rows: CartRow[]): CartSummary {
  const items: CartLine[] = rows.map((r) => ({
    item_id: r.dish.id,
    name: r.dish.name,
    quantity: r.quantity,
    unit_price: r.dish.price,
    line_total: r.dish.price * r.quantity,
  }));
  const subtotal = items.reduce((s, i) => s + i.line_total, 0);
  const restaurantIds = new Set(rows.map((r) => r.restaurant.id));
  const deliveryFee = rows.reduce((s, r) => (restaurantIds.delete(r.restaurant.id) ? s + r.restaurant.deliveryFee : s), 0);
  return { items, ...cartTotals(subtotal, deliveryFee) };
}

/** Loads the authenticated user's cart with dish + restaurant rows. Always filtered by userId. */
export async function loadCart(userId: string, exec: DbExecutor = db): Promise<CartState> {
  const rows = await exec
    .select({ cartItem: schema.cartItems, dish: schema.dishes, restaurant: schema.restaurants })
    .from(schema.carts)
    .innerJoin(schema.cartItems, eq(schema.cartItems.cartId, schema.carts.id))
    .innerJoin(schema.dishes, eq(schema.dishes.id, schema.cartItems.dishId))
    .innerJoin(schema.restaurants, eq(schema.restaurants.id, schema.dishes.restaurantId))
    .where(eq(schema.carts.userId, userId));

  const cartRows: CartRow[] = rows
    .filter((r) => r.cartItem.quantity > 0)
    .map((r) => ({ dish: r.dish, restaurant: r.restaurant, quantity: r.cartItem.quantity }))
    .sort((a, b) => a.dish.id.localeCompare(b.dish.id));

  const totals = cartTotalsFromRows(cartRows);
  return { ...totals, rows: cartRows, fingerprint: fingerprintOfLines(totals.items) };
}

/**
 * add_to_cart sets the ABSOLUTE quantity of an item in the user's cart:
 *   quantity >= 1 -> item is in the cart with exactly that quantity
 *   quantity <= 0 -> item is removed
 * This is what lets the agent edit an existing cart ("make it two", "remove the drink")
 * with the fixed set of eight tools.
 */
export async function addToCart(userId: string, input: AddToCartInput): Promise<AddToCartOutput> {
  const profile: UserProfile = await getProfile(userId);
  const itemId = (input.item_id ?? '').trim();
  const rawQty = Number(input.quantity);
  if (!itemId) throw new AppError('NOT_FOUND', 'item_id is required.');
  if (!Number.isFinite(rawQty)) throw new AppError('NOT_FOUND', 'quantity must be a whole number.');
  const quantity = Math.trunc(rawQty);

  const [dish] = await db.select().from(schema.dishes).where(eq(schema.dishes.id, itemId)).limit(1);
  if (!dish) throw new AppError('NOT_FOUND', `Dish ${itemId} was not found.`);
  const [restaurant] = await db.select().from(schema.restaurants).where(eq(schema.restaurants.id, dish.restaurantId)).limit(1);
  if (!restaurant) throw new AppError('NOT_FOUND', `Restaurant for dish ${itemId} was not found.`);

  // ---- Guardrails: enforced here, in code, for every path into the cart ----
  if (quantity > 0) {
    const check = checkDishForProfile(profile, {
      id: dish.id,
      name: dish.name,
      description: dish.description,
      vegType: dish.vegType,
      jainFriendly: dish.jainFriendly,
      allergens: dish.allergens,
    });
    if (!check.ok && check.code) {
      throw new AppError(check.code, check.message!, check.details);
    }
    if (!dish.available && !restaurant.isOpen) {
      throw new AppError('ITEM_UNAVAILABLE', `${dish.name} is not available right now.`, { item_id: dish.id });
    }
    if (!dish.available) {
      throw new AppError('ITEM_UNAVAILABLE', `${dish.name} is currently unavailable at ${restaurant.name}.`, {
        item_id: dish.id,
      });
    }
  }

  await db.transaction(async (tx) => {
    const cartId = await ensureCart(userId, tx as unknown as DbExecutor);
    if (quantity <= 0) {
      await tx.delete(schema.cartItems).where(and(eq(schema.cartItems.cartId, cartId), eq(schema.cartItems.dishId, dish.id)));
    } else {
      await tx
        .insert(schema.cartItems)
        .values({ cartId, dishId: dish.id, quantity })
        .onConflictDoUpdate({
          target: [schema.cartItems.cartId, schema.cartItems.dishId],
          set: { quantity, addedAt: sql`now()` },
        });
    }
    await tx.update(schema.carts).set({ updatedAt: new Date() }).where(eq(schema.carts.id, cartId));
  });

  const state = await loadCart(userId);
  const warnings: Warning[] = [];
  const restaurantIds = Array.from(new Set(state.rows.map((r) => r.restaurant.id)));
  const closed = state.rows.filter((r) => !r.restaurant.isOpen);
  if (closed.length > 0) {
    const names = Array.from(new Set(closed.map((r) => r.restaurant.name)));
    warnings.push({
      code: 'RESTAURANT_CLOSED',
      message: `${names.join(', ')} ${names.length > 1 ? 'are' : 'is'} closed right now; an order from a closed restaurant cannot be placed.`,
    });
  }
  for (const rid of restaurantIds) {
    const r = state.rows.find((row) => row.restaurant.id === rid)!.restaurant;
    if (state.subtotal < r.minOrder) {
      warnings.push({
        code: 'MIN_ORDER_NOTE',
        message: `${r.name} suggests a minimum order of ₹${r.minOrder}. This is a note, not a block.`,
      });
    }
  }
  if (state.total > profile.defaultBudget) {
    warnings.push({
      code: 'BUDGET_EXCEEDED',
      message: `Cart total ₹${state.total} is above your budget of ₹${profile.defaultBudget}. You can keep editing the cart, but this order cannot be placed over budget.`,
    });
  }
  if (state.total > HIGH_VALUE_THRESHOLD) {
    warnings.push({
      code: 'HIGH_VALUE',
      message: `Cart total ₹${state.total} is above ₹2,000. Placing it needs a second explicit confirmation: preview_order once, ask again, then call preview_order a second time for a fresh confirmation id.`,
    });
  }

  return {
    cart: {
      items: state.items,
      subtotal: state.subtotal,
      delivery_fee: state.delivery_fee,
      taxes: state.taxes,
      total: state.total,
    },
    warnings,
  };
}

export async function viewCart(userId: string): Promise<ViewCartOutput> {
  const profile = await getProfile(userId);
  const state = await loadCart(userId);
  return {
    items: state.items,
    subtotal: state.subtotal,
    delivery_fee: state.delivery_fee,
    taxes: state.taxes,
    total: state.total,
    budget: profile.defaultBudget,
    over_budget: state.total > profile.defaultBudget,
  };
}

export async function removeCartItems(cartId: string, dishIds: string[], tx: typeof db = db) {
  if (dishIds.length === 0) return;
  await tx.delete(schema.cartItems).where(and(eq(schema.cartItems.cartId, cartId), inArray(schema.cartItems.dishId, dishIds)));
}
