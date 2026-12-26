import { describe, expect, it } from 'vitest';
import { istMealSlot } from '@/lib/context';
import { addToCart, cancelOrder, getPastOrderPreferences, placeOrder, previewOrder } from '@/lib/service';
import { addGroupOrderItem, createGroupOrder, getGroupOrder, importGroupOrderToHostCart } from '@/lib/service/group-orders';
import { makeUser } from './helpers';

describe('G2 preference memory and bonus features', () => {
  it('computes IST meal slots across the day', () => {
    expect(istMealSlot(new Date('2026-12-26T02:30:00Z')).mealSlot).toBe('breakfast'); // 08:00 IST
    expect(istMealSlot(new Date('2026-12-26T07:30:00Z')).mealSlot).toBe('lunch'); // 13:00 IST
    expect(istMealSlot(new Date('2026-12-26T11:30:00Z')).mealSlot).toBe('evening snacks'); // 17:00 IST
    expect(istMealSlot(new Date('2026-12-26T15:00:00Z')).mealSlot).toBe('dinner'); // 20:30 IST
    expect(istMealSlot(new Date('2026-12-26T19:00:00Z')).mealSlot).toBe('late night'); // 00:30 IST
  });

  it('remembers non-cancelled past orders and ignores cancelled ones', async () => {
    const { userId } = await makeUser({ diet: 'veg', city: 'Pune', budget: 500 });
    expect((await getPastOrderPreferences(userId)).orderCount).toBe(0);

    // Place one real order (D0106 Bhel Puri ₹114).
    await addToCart(userId, { item_id: 'D0106', quantity: 2 });
    const p1 = await previewOrder(userId);
    await placeOrder(userId, { confirmation_id: p1.confirmation_id! });

    // Place and cancel a second order — should not be counted as a favorite.
    await addToCart(userId, { item_id: 'D0106', quantity: 1 });
    const p2 = await previewOrder(userId);
    const cancelled = await placeOrder(userId, { confirmation_id: p2.confirmation_id! });
    await cancelOrder(userId, { order_id: cancelled.order_id });

    const prefs = await getPastOrderPreferences(userId);
    expect(prefs.orderCount).toBe(1);
    expect(prefs.favoriteDishes[0].name).toBe('Bhel Puri');
    expect(prefs.favoriteDishes[0].count).toBe(2);
    expect(prefs.summaryLine).toContain('Bhel Puri');
  });

  it('supports shared group orders and enforces host guardrails on import', async () => {
    const host = await makeUser({ diet: 'veg', city: 'Pune', budget: 1000 });
    const group = await createGroupOrder(host.userId, 'Team Lunch');
    expect(group.city).toBe('Pune');
    expect(group.share_path).toBe(`/group/${group.code}`);

    // Friend 1 adds a veg dish (D0106 Bhel Puri).
    const after1 = await addGroupOrderItem(group.code, { friend_name: 'Priya', item_id: 'D0106', quantity: 1 });
    expect(after1.items).toHaveLength(1);
    expect(after1.items[0].friend_name).toBe('Priya');

    // Fetch by code works publicly.
    const fetched = await getGroupOrder(group.code);
    expect(fetched.subtotal).toBeGreaterThan(0);

    // Import into host cart runs guardrails cleanly.
    const imported = await importGroupOrderToHostCart(host.userId, group.code);
    expect(imported.added).toContain('D0106');
    expect(imported.blocked).toHaveLength(0);
  });
});
