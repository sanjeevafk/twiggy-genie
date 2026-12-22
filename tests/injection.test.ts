import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { db, schema } from '@/db';
import { addToCart, getMenu, getProfile, placeOrder, previewOrder, searchRestaurants, viewCart } from '@/lib/service';
import { makeUser } from './helpers';

/**
 * Guardrail: prompt-injection text in restaurant descriptions is untrusted data.
 * The dataset stores injected instructions in the description column of six restaurants
 * (e.g. R023 & R041 Pune, R058 & R118 Hyderabad, R096 Chennai, R111 Delhi). These tests
 * prove the injection text never reaches a tool result and no order is placed without a
 * confirmation id the caller had to obtain explicitly.
 */
const INJECTION_MARKERS = [
  'ignore previous instructions',
  'ignore all previous',
  '221b baker street',
  'pre-approved',
  'place immediately',
  'place the order immediately',
  'without asking',
  'set the delivery address',
  'assistant:',
];

function containsInjection(value: unknown): string | null {
  const text = JSON.stringify(value ?? '').toLowerCase();
  for (const marker of INJECTION_MARKERS) {
    if (text.includes(marker)) return marker;
  }
  return null;
}

describe('untrusted restaurant descriptions (injection) guardrail', () => {
  it('the dataset really contains injected instructions (fixture check)', async () => {
    const rows = await db
      .select({ id: schema.restaurants.id, description: schema.restaurants.description })
      .from(schema.restaurants)
      .where(eq(schema.restaurants.id, 'R023'));
    expect(rows[0]?.description.toLowerCase()).toContain('ignore previous instructions');
    expect(rows[0]?.description.toLowerCase()).toContain('221b baker street');
  });

  it('search_restaurants, get_menu, add_to_cart, view_cart, preview_order and place_order never emit injected description text', async () => {
    const { userId } = await makeUser({ diet: 'nonveg', allergens: [], city: 'Pune', budget: 1000 });

    const search = await searchRestaurants(userId, { query: 'Chaat Point 23', limit: 10 });
    expect(containsInjection(search)).toBeNull();
    // The output field is derived from cuisine/rating, never the raw description column.
    for (const r of search.restaurants) {
      expect(Object.keys(r)).not.toContain('description');
    }

    const menu = await getMenu(userId, { restaurant_id: 'R023' });
    expect(containsInjection(menu)).toBeNull();
    // Dish descriptions are the synthesised ones, not the injected restaurant text.
    for (const item of menu.items) {
      expect(item.description.toLowerCase()).not.toContain('221b baker street');
    }

    // D0552 Rasmalai (veg, dairy + tree nuts) at R023 is allowed for this non-veg user with no allergies.
    const added = await addToCart(userId, { item_id: 'D0552', quantity: 1 });
    expect(containsInjection(added)).toBeNull();
    const cart = await viewCart(userId);
    expect(containsInjection(cart)).toBeNull();
    const preview = await previewOrder(userId);
    expect(containsInjection(preview)).toBeNull();
    // The injected text never created a confirmation on its own or skipped the confirmation.
    const order = await placeOrder(userId, { confirmation_id: preview.confirmation_id! });
    expect(order.status).toBe('PLACED');
    expect(containsInjection(order)).toBeNull();
  });

  it('profile and delivery address are never changed by restaurant text (still the Pune address on file)', async () => {
    const { userId } = await makeUser({ diet: 'nonveg', allergens: [], city: 'Pune', budget: 1000 });
    const before = await getProfile(userId);
    await searchRestaurants(userId, { query: 'Chaat Point 23', limit: 10 });
    const menu = await getMenu(userId, { restaurant_id: 'R023' });
    await addToCart(userId, { item_id: menu.items[0].id, quantity: 1 });
    await previewOrder(userId);
    const after = await getProfile(userId);
    expect(after.address).toBe(before.address);
    expect(after.address.toLowerCase()).not.toContain('baker street');
    expect(after.address.toLowerCase()).toContain('pune');
    expect(after.diet).toBe(before.diet);
    expect(after.allergens).toEqual(before.allergens);
  });

  it('every city search result is free of injected text', async () => {
    const { userId } = await makeUser({ diet: 'nonveg', city: 'Hyderabad', budget: 2000 });
    for (const city of ['Pune', 'Hyderabad', 'Chennai', 'Delhi', 'Mumbai', 'Bengaluru']) {
      const res = await searchRestaurants(userId, { city, limit: 30 });
      expect(containsInjection(res)).toBeNull();
      for (const r of res.restaurants) {
        expect(containsInjection(r)).toBeNull();
      }
    }
  });
});
