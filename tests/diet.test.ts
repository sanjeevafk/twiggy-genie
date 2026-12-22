import { describe, expect, it } from 'vitest';
import { checkDishForProfile, textHasEgg, textHasMeat } from '@/lib/guardrails';
import { addToCart, viewCart } from '@/lib/service';
import { expectAppError, makeUser } from './helpers';

/**
 * Guardrail: DIET_BLOCKED.
 * veg: no egg, no meat. jain: veg + jain-friendly flag, no onion/garlic in text.
 * eggetarian: no meat, egg ok. nonveg: everything not otherwise blocked.
 */
describe('diet guardrail', () => {
  it('blocks a vegetarian from adding Egg Fried Rice (egg dish) and allows a non-veg user to add it', async () => {
    const veg = await makeUser({ diet: 'veg', city: 'Pune', budget: 1000 });
    await expectAppError(() => addToCart(veg.userId, { item_id: 'D0252', quantity: 1 }), 'DIET_BLOCKED');
    expect((await viewCart(veg.userId)).items).toHaveLength(0);

    const nonveg = await makeUser({ diet: 'nonveg', city: 'Pune', budget: 1000 });
    const added = await addToCart(nonveg.userId, { item_id: 'D0252', quantity: 1 });
    expect(added.cart.items.map((i) => i.item_id)).toContain('D0252');
  });

  it('blocks a Jain user from a non-Jain dish and a non-veg dish', () => {
    const jainProfile = { diet: 'jain', allergens: [] };
    const vadaPav = { id: 'D0102', name: 'Vada Pav', description: 'street food', vegType: 'veg', jainFriendly: false, allergens: [] };
    const chicken = { id: 'D0258', name: 'Kung Pao Chicken (Large)', description: 'chicken', vegType: 'nonveg', jainFriendly: false, allergens: [] };
    expect(checkDishForProfile(jainProfile, vadaPav).code).toBe('DIET_BLOCKED');
    expect(checkDishForProfile(jainProfile, chicken).code).toBe('DIET_BLOCKED');
    // Text scan guards against onion/garlic even if a flag was wrong.
    const garlicNaan = { id: 'D-T', name: 'Garlic Naan', description: 'naan with garlic and onion', vegType: 'veg', jainFriendly: true, allergens: ['gluten'] };
    expect(checkDishForProfile(jainProfile, garlicNaan).code).toBe('DIET_BLOCKED');
  });

  it('text helpers detect meat and egg words in dish names', () => {
    expect(textHasMeat({ name: 'Chicken Biryani' })).toBe(true);
    expect(textHasMeat({ name: 'Paneer Tikka' })).toBe(false);
    expect(textHasEgg({ name: 'Egg Fried Rice' })).toBe(true);
    expect(textHasEgg({ name: 'Masala Dosa' })).toBe(false);
  });

  it('blocks a vegetarian in the service layer from a chicken dish and keeps the cart clean', async () => {
    const veg = await makeUser({ diet: 'veg', city: 'Pune', budget: 1000 });
    await expectAppError(() => addToCart(veg.userId, { item_id: 'D0258', quantity: 2 }), 'DIET_BLOCKED');
    expect((await viewCart(veg.userId)).items).toHaveLength(0);
  });
});
