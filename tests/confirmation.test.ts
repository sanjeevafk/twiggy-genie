import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { db, schema } from '@/db';
import { addToCart, placeOrder, previewOrder } from '@/lib/service';
import { expectAppError, makeUser } from './helpers';

/**
 * Guardrail: confirmation ids and the >₹2,000 second confirmation.
 * D0106 Bhel Puri ₹114 (R005: delivery ₹40, tax ₹6 => total ₹160).
 * D1376 Prawn Curry ₹706 at R056 (Mumbai, open; delivery ₹50): 3 × 706 = 2118 + 50 + 106 = ₹2274.
 */
describe('confirmation guardrail', () => {
  it('requires a confirmation id (missing => CONFIRMATION_REQUIRED, malformed => CONFIRMATION_INVALID)', async () => {
    const { userId } = await makeUser({ diet: 'veg', city: 'Pune', budget: 500 });
    await addToCart(userId, { item_id: 'D0106', quantity: 1 });
    await expectAppError(() => placeOrder(userId, {} as { confirmation_id: string }), 'CONFIRMATION_REQUIRED');
    await expectAppError(() => placeOrder(userId, { confirmation_id: '' }), 'CONFIRMATION_REQUIRED');
    await expectAppError(() => placeOrder(userId, { confirmation_id: 'not-a-uuid' }), 'CONFIRMATION_INVALID');
  });

  it('is single-use, bound to the user and to the exact cart', async () => {
    const a = await makeUser({ diet: 'veg', city: 'Pune', budget: 500 });
    const b = await makeUser({ diet: 'veg', city: 'Pune', budget: 500 });
    await addToCart(a.userId, { item_id: 'D0106', quantity: 1 });
    const preview = await previewOrder(a.userId);

    // Another user cannot use A's confirmation id.
    await expectAppError(() => placeOrder(b.userId, { confirmation_id: preview.confirmation_id! }), 'CONFIRMATION_INVALID');

    // Cart changed after preview -> old id no longer matches.
    const a2 = await makeUser({ diet: 'veg', city: 'Pune', budget: 500 });
    await addToCart(a2.userId, { item_id: 'D0106', quantity: 1 });
    const p2 = await previewOrder(a2.userId);
    await addToCart(a2.userId, { item_id: 'D0106', quantity: 2 });
    await expectAppError(() => placeOrder(a2.userId, { confirmation_id: p2.confirmation_id! }), 'CONFIRMATION_INVALID');

    // Valid placement succeeds, and replaying the same id is rejected.
    const order = await placeOrder(a.userId, { confirmation_id: preview.confirmation_id! });
    expect(order.status).toBe('PLACED');
    await expectAppError(() => placeOrder(a.userId, { confirmation_id: preview.confirmation_id! }), 'CONFIRMATION_INVALID');
  });

  it('rejects an expired confirmation with CONFIRMATION_EXPIRED', async () => {
    const { userId } = await makeUser({ diet: 'veg', city: 'Pune', budget: 500 });
    await addToCart(userId, { item_id: 'D0106', quantity: 1 });
    const preview = await previewOrder(userId);
    await db
      .update(schema.confirmations)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(and(eq(schema.confirmations.id, preview.confirmation_id as string), eq(schema.confirmations.userId, userId)));
    await expectAppError(() => placeOrder(userId, { confirmation_id: preview.confirmation_id! }), 'CONFIRMATION_EXPIRED');
  });

  it('above ₹2,000: first preview warns HIGH_VALUE, placing with it => CONFIRMATION_REQUIRED, second preview needs a fresh id and then places', async () => {
    const { userId } = await makeUser({ diet: 'nonveg', city: 'Mumbai', budget: 5000 });
    const added = await addToCart(userId, { item_id: 'D1376', quantity: 3 });
    expect(added.cart.total).toBeGreaterThan(2000);
    expect(added.warnings.map((w) => w.code)).toContain('HIGH_VALUE');

    const first = await previewOrder(userId);
    expect(first.total).toBe(2274);
    expect(first.warnings.map((w) => w.code)).toContain('HIGH_VALUE');
    expect(first.blocked_reasons).toHaveLength(0);

    // Stage-1 confirmation cannot place a high-value order.
    await expectAppError(() => placeOrder(userId, { confirmation_id: first.confirmation_id! }), 'CONFIRMATION_REQUIRED');

    // Second preview for the same cart issues a fresh id and no HIGH_VALUE warning.
    const second = await previewOrder(userId);
    expect(second.confirmation_id!).not.toBe(first.confirmation_id!);
    expect(second.warnings.map((w) => w.code)).not.toContain('HIGH_VALUE');

    // The fresh id places the order. Once placed, the cart is cleared, so the old stage-1 id
    // is refused again (the cart it was bound to no longer exists).
    const order = await placeOrder(userId, { confirmation_id: second.confirmation_id! });
    expect(order.status).toBe('PLACED');
    expect(order.total).toBe(2274);
    await expectAppError(() => placeOrder(userId, { confirmation_id: first.confirmation_id! }), 'CONFIRMATION_INVALID');
  });

  it('expired stage-1 confirmation above ₹2,000 does not unlock stage-2 on next preview', async () => {
    const { userId } = await makeUser({ diet: 'nonveg', city: 'Mumbai', budget: 5000 });
    await addToCart(userId, { item_id: 'D1376', quantity: 3 });

    const first = await previewOrder(userId);
    expect(first.warnings.map((w) => w.code)).toContain('HIGH_VALUE');

    // Expire the stage-1 confirmation.
    await db
      .update(schema.confirmations)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(and(eq(schema.confirmations.id, first.confirmation_id as string), eq(schema.confirmations.userId, userId)));

    // Next preview must still require stage-1 confirmation (emit HIGH_VALUE warning).
    const retry = await previewOrder(userId);
    expect(retry.warnings.map((w) => w.code)).toContain('HIGH_VALUE');
    await expectAppError(() => placeOrder(userId, { confirmation_id: retry.confirmation_id! }), 'CONFIRMATION_REQUIRED');
  });
});
