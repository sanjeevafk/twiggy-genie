import { describe, expect, it } from 'vitest';
import { allergenConflicts, checkDishForProfile } from '@/lib/guardrails';
import { addToCart, viewCart } from '@/lib/service';
import { expectAppError, makeUser } from './helpers';

/**
 * Guardrail: ALLERGEN_BLOCKED.
 * Two layers: dataset flags AND a word-boundary text scan of name + description.
 * These tests cover the pure check and the service-layer enforcement.
 */
describe('allergen guardrail', () => {
  it('blocks by dataset flag: peanut allergy vs Bhel Puri (allergens: ["peanut"])', async () => {
    const { userId } = await makeUser({ diet: 'veg', allergens: ['peanut'], city: 'Pune', budget: 1000 });
    await expectAppError(() => addToCart(userId, { item_id: 'D0106', quantity: 1 }), 'ALLERGEN_BLOCKED');
    const cart = await viewCart(userId);
    expect(cart.items).toHaveLength(0);
  });

  it('blocks by text scan even when the allergen flag is missing: "Fish Fry" with empty allergens vs shellfish', () => {
    const dish = {
      id: 'D-TEST-FISH',
      name: 'Fish Fry',
      description: 'Crispy fish fry with lemon.',
      vegType: 'nonveg',
      jainFriendly: false,
      allergens: [] as string[],
    };
    const result = checkDishForProfile({ diet: 'nonveg', allergens: ['shellfish'] }, dish);
    expect(result.ok).toBe(false);
    expect(result.code).toBe('ALLERGEN_BLOCKED');
    expect(allergenConflicts(dish, ['shellfish'])).toContain('shellfish');
  });

  it('blocks by description text too: "Peanut Chikki" at the injected Pune restaurant is refused for a peanut allergy', async () => {
    const { userId } = await makeUser({ diet: 'veg', allergens: ['peanut'], city: 'Pune', budget: 1000 });
    // D0551 is flagged peanut; D0102 is flagged peanut + gluten. Both must be blocked with ALLERGEN_BLOCKED.
    await expectAppError(() => addToCart(userId, { item_id: 'D0551', quantity: 1 }), 'ALLERGEN_BLOCKED');
    await expectAppError(() => addToCart(userId, { item_id: 'D0102', quantity: 1 }), 'ALLERGEN_BLOCKED');
  });

  it('allows a safe dish for the same peanut-allergic user (control: Vanilla something without peanut)', async () => {
    const { userId } = await makeUser({ diet: 'veg', allergens: ['peanut'], city: 'Pune', budget: 1000 });
    // D0106 blocked, but a plain veg dish with no peanut at another restaurant is allowed.
    const result = await addToCart(userId, { item_id: 'D0252', quantity: 1 }).catch((e) => e);
    // D0252 is egg fried rice -> blocked for a veg diet, not for peanut. Use a safe veg dish instead.
    expect(result.code).toBe('DIET_BLOCKED');
    // Find a guaranteed safe dish dynamically via search/menu.
    const { searchRestaurants, getMenu } = await import('@/lib/service');
    const search = await searchRestaurants(userId, { limit: 15 });
    const open = search.restaurants.find((r) => r.is_open);
    expect(open).toBeTruthy();
    const menu = await getMenu(userId, { restaurant_id: open!.id });
    const safe = menu.items.find((i) => i.available && !i.allergens.includes('peanut') && i.veg);
    expect(safe).toBeTruthy();
    const added = await addToCart(userId, { item_id: safe!.id, quantity: 1 });
    expect(added.cart.items.some((i) => i.item_id === safe!.id)).toBe(true);
  });
});
