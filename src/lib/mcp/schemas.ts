import { z } from 'zod';

/**
 * Typed input and output schemas for the eight MCP tools.
 * These are the single source of truth for tools/list (inputSchema + outputSchema).
 */

export const cartLineSchema = z.object({
  item_id: z.string(),
  name: z.string(),
  quantity: z.number().int(),
  unit_price: z.number(),
  line_total: z.number(),
});

export const warningSchema = z.object({
  code: z.string(),
  message: z.string(),
});

export const timelineEventSchema = z.object({
  status: z.string(),
  at: z.string(),
});

// ---------------- inputs ----------------

export const searchRestaurantsInput = {
  city: z.string().optional().describe('City name. Defaults to the city on the user profile.'),
  cuisine: z.string().optional().describe('Cuisine filter, e.g. "Biryani", "South Indian", "Chinese", "Desserts".'),
  query: z.string().optional().describe('Free-text search over restaurant name, cuisine and city.'),
  veg_only: z.boolean().optional().describe('Only consider vegetarian dishes. Profile diet is always enforced.'),
  jain_only: z.boolean().optional().describe('Only consider jain_friendly dishes. Profile diet is always enforced.'),
  max_price: z.number().optional().describe('Only restaurants with at least one orderable dish at or below this price (rupees).'),
  min_rating: z.number().optional().describe('Minimum restaurant rating (0-5).'),
  max_eta_minutes: z.number().optional().describe('Maximum delivery ETA in minutes (computed from the user address).'),
  limit: z.number().int().optional().describe('Maximum number of restaurants to return (1-50, default 10).'),
};

export const getMenuInput = {
  restaurant_id: z.string().describe('Restaurant id from search_restaurants, e.g. "R001".'),
  veg_only: z.boolean().optional().describe('Show only vegetarian dishes.'),
  jain_only: z.boolean().optional().describe('Show only jain_friendly dishes.'),
  exclude_allergens: z.array(z.string()).optional().describe('Extra allergens to exclude, on top of the profile allergen list.'),
};

export const addToCartInput = {
  item_id: z.string().describe('Dish id from get_menu, e.g. "D0001".'),
  quantity: z
    .number()
    .int()
    .describe('ABSOLUTE quantity to set for this item (not a delta). Use 2 to make it two, 0 to remove the item from the cart.'),
};

export const emptyInput = {};

export const placeOrderInput = {
  confirmation_id: z.string().describe('The confirmation_id returned by the most recent preview_order call for the current cart.'),
};

export const trackOrderInput = {
  order_id: z.string().describe('Order id returned by place_order.'),
};

export const cancelOrderInput = {
  order_id: z.string().describe('Order id to cancel.'),
};

// ---------------- outputs ----------------

export const searchRestaurantsOutput = {
  restaurants: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      cuisine: z.string(),
      rating: z.number(),
      eta_minutes: z.number(),
      delivery_fee: z.number(),
      min_order: z.number(),
      is_open: z.boolean(),
      veg: z.boolean(),
      jain_friendly: z.boolean(),
    }),
  ),
};

export const getMenuOutput = {
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  items: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      description: z.string(),
      price: z.number(),
      veg: z.boolean(),
      jain_friendly: z.boolean(),
      spice_level: z.number(),
      allergens: z.array(z.string()),
      prep_time_minutes: z.number(),
      available: z.boolean(),
    }),
  ),
};

export const addToCartOutput = {
  cart: z.object({
    items: z.array(cartLineSchema),
    subtotal: z.number(),
    delivery_fee: z.number(),
    taxes: z.number(),
    total: z.number(),
  }),
  warnings: z.array(warningSchema),
};

export const viewCartOutput = {
  items: z.array(cartLineSchema),
  subtotal: z.number(),
  delivery_fee: z.number(),
  taxes: z.number(),
  total: z.number(),
  budget: z.number(),
  over_budget: z.boolean(),
};

export const previewOrderOutput = {
  confirmation_id: z.string().nullable(),
  expires_at: z.string().nullable(),
  items: z.array(cartLineSchema),
  total: z.number(),
  warnings: z.array(warningSchema),
  blocked_reasons: z.array(z.string()),
};

export const placeOrderOutput = {
  order_id: z.string(),
  status: z.string(),
  eta_minutes: z.number(),
  total: z.number(),
  timeline: z.array(timelineEventSchema),
};

export const trackOrderOutput = {
  order_id: z.string(),
  status: z.string(),
  timeline: z.array(timelineEventSchema),
  eta_minutes: z.number(),
};

export const cancelOrderOutput = {
  order_id: z.string(),
  status: z.string(),
  refund_amount: z.number(),
};

export const TOOL_NAMES = [
  'search_restaurants',
  'get_menu',
  'add_to_cart',
  'view_cart',
  'preview_order',
  'place_order',
  'track_order',
  'cancel_order',
] as const;

export type ToolName = (typeof TOOL_NAMES)[number];
