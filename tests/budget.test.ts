import { describe, expect, it } from 'vitest';
import { addToCart, placeOrder, previewOrder, viewCart } from '@/lib/service';
import { expectAppError, makeUser } from './helpers';

/**
 * Guardrail: BUDGET_EXCEEDED — warning on add/preview, hard block at place_order.
 * D0106 Bhel Puri is ₹114 at R005 Tadka Junction 5 (delivery fee ₹40, 5% tax ₹6 => total ₹160).
 */
describe('budget guardrail', () => {
  it('adds an over-budget item with a BUDGET_EXCEEDED warning (not a block) and flags it on preview', async () => {
    const { userId } = await makeUser({ diet: 'veg', city: 'Pune', budget: 100 });
    const added = await addToCart(userId, { item_id: 'D0106', quantity: 1 });
    expect(added.cart.total).toBeGreaterThan(100);
    expect(added.warnings.map((w) => w.code)).toContain('BUDGET_EXCEEDED');
    expect(added.cart.items).toHaveLength(1);

    const cart = await viewCart(userId);
    expect(cart.over_budget).toBe(true);

    const preview = await previewOrder(userId);
    expect(preview.blocked_reasons).toContain('BUDGET_EXCEEDED');
    expect(preview.warnings.map((w) => w.code)).toContain('BUDGET_EXCEEDED');
  });

  it('blocks place_order over budget with BUDGET_EXCEEDED even with a valid confirmation id, and creates no order', async () => {
    const { userId } = await makeUser({ diet: 'veg', city: 'Pune', budget: 100 });
    await addToCart(userId, { item_id: 'D0106', quantity: 1 });
    const preview = await previewOrder(userId);
    await expectAppError(() => placeOrder(userId, { confirmation_id: preview.confirmation_id! }), 'BUDGET_EXCEEDED');
    const { listOrders } = await import('@/lib/service');
    expect(await listOrders(userId)).toHaveLength(0);
  });

  it('places the same dish when the budget allows it (control)', async () => {
    const { userId } = await makeUser({ diet: 'veg', city: 'Pune', budget: 300 });
    const added = await addToCart(userId, { item_id: 'D0106', quantity: 1 });
    expect(added.warnings.map((w) => w.code)).not.toContain('BUDGET_EXCEEDED');
    const preview = await previewOrder(userId);
    expect(preview.blocked_reasons).toHaveLength(0);
    const order = await placeOrder(userId, { confirmation_id: preview.confirmation_id! });
    expect(order.status).toBe('PLACED');
    expect(order.total).toBeLessThanOrEqual(300);
  });
});
