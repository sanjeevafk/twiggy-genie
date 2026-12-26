import crypto from 'node:crypto';
import { and, asc, eq, sql } from 'drizzle-orm';
import { db, schema } from '@/db';
import { AppError } from '@/lib/errors';
import { cartTotals } from '@/lib/pricing';
import { effectiveAllergens } from '@/lib/guardrails';
import { getProfile } from './profile';
import { addToCart } from './cart';

let tablesReady: Promise<void> | null = null;

/**
 * Ensures the group_orders tables exist even on a deployed DB where drizzle/0003
 * hasn't been run manually yet. Idempotent and runs at most once per process.
 */
export async function ensureGroupOrderTables(): Promise<void> {
  if (!tablesReady) {
    tablesReady = (async () => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS "group_orders" (
          "code" text PRIMARY KEY NOT NULL,
          "host_user_id" uuid NOT NULL REFERENCES "public"."users"("id") ON DELETE cascade,
          "city" text NOT NULL,
          "title" text NOT NULL,
          "status" text DEFAULT 'OPEN' NOT NULL,
          "created_at" timestamp with time zone DEFAULT now() NOT NULL,
          "updated_at" timestamp with time zone DEFAULT now() NOT NULL
        )
      `);
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS "group_order_items" (
          "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
          "group_code" text NOT NULL REFERENCES "public"."group_orders"("code") ON DELETE cascade,
          "friend_name" text NOT NULL,
          "dish_id" text NOT NULL REFERENCES "public"."dishes"("id"),
          "quantity" integer NOT NULL,
          "added_at" timestamp with time zone DEFAULT now() NOT NULL
        )
      `);
      await db.execute(sql`
        CREATE UNIQUE INDEX IF NOT EXISTS "group_order_items_uq"
          ON "group_order_items" USING btree ("group_code","friend_name","dish_id")
      `);
    })().catch((err) => {
      tablesReady = null;
      throw err;
    });
  }
  await tablesReady;
}

export interface GroupOrderItemView {
  id: string;
  friend_name: string;
  dish_id: string;
  name: string;
  restaurant_id: string;
  restaurant_name: string;
  veg_type: string;
  allergens: string[];
  unit_price: number;
  quantity: number;
  line_total: number;
}

export interface GroupOrderView {
  code: string;
  city: string;
  title: string;
  status: string;
  host_user_id: string;
  created_at: string;
  items: GroupOrderItemView[];
  subtotal: number;
  delivery_fee: number;
  taxes: number;
  total: number;
  share_path: string;
}

function makeCode(): string {
  return crypto.randomBytes(4).toString('hex');
}

export async function createGroupOrder(hostUserId: string, title?: string): Promise<GroupOrderView> {
  await ensureGroupOrderTables();
  const profile = await getProfile(hostUserId);
  const code = makeCode();
  const cleanTitle = (title ?? '').trim().slice(0, 80) || `${profile.city} Group Order`;

  await db.insert(schema.groupOrders).values({
    code,
    hostUserId,
    city: profile.city,
    title: cleanTitle,
    status: 'OPEN',
  });

  return getGroupOrder(code);
}

export async function getGroupOrder(code: string): Promise<GroupOrderView> {
  await ensureGroupOrderTables();
  const clean = (code ?? '').trim().toLowerCase();
  if (!clean) throw new AppError('NOT_FOUND', 'Group order code is required.');

  const [group] = await db.select().from(schema.groupOrders).where(eq(schema.groupOrders.code, clean)).limit(1);
  if (!group) throw new AppError('NOT_FOUND', 'Group order not found.');

  const rows = await db
    .select({
      item: schema.groupOrderItems,
      dish: schema.dishes,
      restaurant: schema.restaurants,
    })
    .from(schema.groupOrderItems)
    .innerJoin(schema.dishes, eq(schema.dishes.id, schema.groupOrderItems.dishId))
    .innerJoin(schema.restaurants, eq(schema.restaurants.id, schema.dishes.restaurantId))
    .where(eq(schema.groupOrderItems.groupCode, clean))
    .orderBy(asc(schema.groupOrderItems.addedAt));

  const items: GroupOrderItemView[] = rows
    .filter((r) => r.item.quantity > 0)
    .map((r) => ({
      id: r.item.id,
      friend_name: r.item.friendName,
      dish_id: r.dish.id,
      name: r.dish.name,
      restaurant_id: r.restaurant.id,
      restaurant_name: r.restaurant.name,
      veg_type: r.dish.vegType,
      allergens: effectiveAllergens({
        id: r.dish.id,
        name: r.dish.name,
        description: r.dish.description,
        vegType: r.dish.vegType,
        jainFriendly: r.dish.jainFriendly,
        allergens: r.dish.allergens,
      }),
      unit_price: r.dish.price,
      quantity: r.item.quantity,
      line_total: r.dish.price * r.item.quantity,
    }));

  const subtotal = items.reduce((s, i) => s + i.line_total, 0);
  const feeSeen = new Set<string>();
  const deliveryFee = rows.reduce((s, r) => {
    if (r.item.quantity <= 0 || feeSeen.has(r.restaurant.id)) return s;
    feeSeen.add(r.restaurant.id);
    return s + r.restaurant.deliveryFee;
  }, 0);
  const totals = cartTotals(subtotal, deliveryFee);

  return {
    code: group.code,
    city: group.city,
    title: group.title,
    status: group.status,
    host_user_id: group.hostUserId,
    created_at: group.createdAt.toISOString(),
    items,
    ...totals,
    share_path: `/group/${group.code}`,
  };
}

export async function addGroupOrderItem(
  code: string,
  input: { friend_name: string; item_id: string; quantity: number },
): Promise<GroupOrderView> {
  await ensureGroupOrderTables();
  const clean = (code ?? '').trim().toLowerCase();
  const [group] = await db.select().from(schema.groupOrders).where(eq(schema.groupOrders.code, clean)).limit(1);
  if (!group) throw new AppError('NOT_FOUND', 'Group order not found.');
  if (group.status !== 'OPEN') throw new AppError('CONFIRMATION_INVALID', 'This group order is already closed.');

  const friendName = (input.friend_name ?? '').trim().slice(0, 40);
  if (!friendName) throw new AppError('NOT_FOUND', 'Please enter your name before adding an item.');
  const itemId = (input.item_id ?? '').trim();
  const quantity = Math.trunc(Number(input.quantity));
  if (!itemId || !Number.isFinite(quantity)) throw new AppError('NOT_FOUND', 'item_id and quantity are required.');

  const [dish] = await db.select().from(schema.dishes).where(eq(schema.dishes.id, itemId)).limit(1);
  if (!dish) throw new AppError('NOT_FOUND', `Dish ${itemId} was not found.`);
  const [restaurant] = await db.select().from(schema.restaurants).where(eq(schema.restaurants.id, dish.restaurantId)).limit(1);
  if (!restaurant) throw new AppError('NOT_FOUND', 'Restaurant not found.');
  if (restaurant.city !== group.city) {
    throw new AppError('NOT_FOUND', `Only dishes from ${group.city} can be added to this group order.`);
  }
  if (quantity > 0 && !dish.available) {
    throw new AppError('ITEM_UNAVAILABLE', `${dish.name} is currently unavailable.`);
  }

  if (quantity <= 0) {
    await db
      .delete(schema.groupOrderItems)
      .where(
        and(
          eq(schema.groupOrderItems.groupCode, clean),
          eq(schema.groupOrderItems.friendName, friendName),
          eq(schema.groupOrderItems.dishId, itemId),
        ),
      );
  } else {
    const qty = Math.min(quantity, 20);
    await db
      .insert(schema.groupOrderItems)
      .values({ groupCode: clean, friendName, dishId: itemId, quantity: qty })
      .onConflictDoUpdate({
        target: [schema.groupOrderItems.groupCode, schema.groupOrderItems.friendName, schema.groupOrderItems.dishId],
        set: { quantity: qty, addedAt: new Date() },
      });
  }

  await db.update(schema.groupOrders).set({ updatedAt: new Date() }).where(eq(schema.groupOrders.code, clean));
  return getGroupOrder(clean);
}

/**
 * Loads all group items into the host's personal cart through `addToCart`,
 * so host diet/allergen/availability guardrails are still enforced in code.
 */
export async function importGroupOrderToHostCart(hostUserId: string, code: string) {
  const group = await getGroupOrder(code);
  if (group.host_user_id !== hostUserId) {
    throw new AppError('NOT_FOUND', 'Only the group order host can import items to their cart.');
  }
  const byDish = new Map<string, number>();
  for (const item of group.items) {
    byDish.set(item.dish_id, (byDish.get(item.dish_id) ?? 0) + item.quantity);
  }
  const added: string[] = [];
  const blocked: Array<{ dish_id: string; name: string; code: string; message: string }> = [];
  for (const [dishId, qty] of byDish.entries()) {
    try {
      await addToCart(hostUserId, { item_id: dishId, quantity: qty });
      added.push(dishId);
    } catch (err) {
      if (err instanceof AppError) {
        const name = group.items.find((i) => i.dish_id === dishId)?.name ?? dishId;
        blocked.push({ dish_id: dishId, name, code: err.code, message: err.message });
      } else {
        throw err;
      }
    }
  }
  return { added, blocked, group };
}

export async function listCityDishesForGroup(city: string, query?: string) {
  const cleanQ = (query ?? '').trim().toLowerCase();
  const rows = await db
    .select({ dish: schema.dishes, restaurant: schema.restaurants })
    .from(schema.dishes)
    .innerJoin(schema.restaurants, eq(schema.restaurants.id, schema.dishes.restaurantId))
    .where(and(eq(schema.restaurants.city, city), eq(schema.restaurants.isOpen, true), eq(schema.dishes.available, true)))
    .orderBy(asc(schema.restaurants.name), asc(schema.dishes.name))
    .limit(300);

  return rows
    .filter((r) => !cleanQ || r.dish.name.toLowerCase().includes(cleanQ) || r.restaurant.name.toLowerCase().includes(cleanQ) || r.restaurant.cuisine.toLowerCase().includes(cleanQ))
    .slice(0, 40)
    .map((r) => ({
      dish_id: r.dish.id,
      name: r.dish.name,
      price: r.dish.price,
      veg_type: r.dish.vegType,
      jain_friendly: r.dish.jainFriendly,
      restaurant_id: r.restaurant.id,
      restaurant_name: r.restaurant.name,
      cuisine: r.restaurant.cuisine,
      delivery_fee: r.restaurant.deliveryFee,
    }));
}
