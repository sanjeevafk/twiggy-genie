/** Shared TypeScript types for the commerce service layer, MCP tools and REST routes. */

export type DietType = 'veg' | 'jain' | 'eggetarian' | 'nonveg';

export interface RestaurantResult {
  id: string;
  name: string;
  cuisine: string;
  rating: number;
  eta_minutes: number;
  delivery_fee: number;
  min_order: number;
  is_open: boolean;
  veg: boolean;
  jain_friendly: boolean;
}

export interface SearchRestaurantsInput {
  city?: string;
  cuisine?: string;
  query?: string;
  veg_only?: boolean;
  jain_only?: boolean;
  max_price?: number;
  min_rating?: number;
  max_eta_minutes?: number;
  limit?: number;
}

export interface SearchRestaurantsOutput {
  restaurants: RestaurantResult[];
}

export interface MenuItem {
  id: string;
  name: string;
  description: string;
  price: number;
  veg: boolean;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  prep_time_minutes: number;
  available: boolean;
}

export interface GetMenuInput {
  restaurant_id: string;
  veg_only?: boolean;
  jain_only?: boolean;
  exclude_allergens?: string[];
}

export interface GetMenuOutput {
  restaurant_id: string;
  restaurant_name: string;
  items: MenuItem[];
}

export interface CartLine {
  item_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
}

export interface Warning {
  code: string;
  message: string;
}

export interface AddToCartInput {
  item_id: string;
  quantity: number;
}

export interface CartSummary {
  items: CartLine[];
  subtotal: number;
  delivery_fee: number;
  taxes: number;
  total: number;
}

export interface AddToCartOutput {
  cart: CartSummary;
  warnings: Warning[];
}

export interface ViewCartOutput extends CartSummary {
  budget: number;
  over_budget: boolean;
}

export interface PreviewOrderOutput {
  confirmation_id: string | null;
  expires_at: string | null;
  items: CartLine[];
  total: number;
  warnings: Warning[];
  blocked_reasons: string[];
}

export interface OrderTimelineEvent {
  status: string;
  at: string;
}

export interface PlaceOrderInput {
  confirmation_id: string;
}

export interface PlaceOrderOutput {
  order_id: string;
  status: string;
  eta_minutes: number;
  total: number;
  timeline: OrderTimelineEvent[];
}

export interface TrackOrderInput {
  order_id: string;
}

export interface TrackOrderOutput {
  order_id: string;
  status: string;
  timeline: OrderTimelineEvent[];
  eta_minutes: number;
}

export interface CancelOrderInput {
  order_id: string;
}

export interface CancelOrderOutput {
  order_id: string;
  status: string;
  refund_amount: number;
}

export type OrderStatus = 'PLACED' | 'ACCEPTED' | 'PREPARING' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'CANCELLED';
