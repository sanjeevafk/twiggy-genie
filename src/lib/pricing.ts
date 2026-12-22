/** Pricing rules. All money values are whole rupees. */
export const TAX_RATE = 0.05; // 5% GST on food subtotal
export const HIGH_VALUE_THRESHOLD = 2000; // above this, a fresh second confirmation is required
export const CONFIRMATION_TTL_SECONDS = 600; // 10 minutes

/** Flat per-restaurant delivery fee derived from the dataset's price band (1..4). */
export function deliveryFeeForPriceBand(priceBand: number): number {
  return 20 + 10 * priceBand;
}

/** Informational minimum order for a price band. Not a hard block (the contract has no MIN_ORDER code). */
export function minOrderForPriceBand(priceBand: number): number {
  return 99 * priceBand;
}

export function computeTaxes(subtotal: number): number {
  return Math.round(subtotal * TAX_RATE);
}

export function cartTotals(subtotal: number, deliveryFee: number) {
  const taxes = subtotal > 0 ? computeTaxes(subtotal) : 0;
  return { subtotal, delivery_fee: deliveryFee, taxes, total: subtotal + deliveryFee + taxes };
}
