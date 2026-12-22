import { asc, eq } from 'drizzle-orm';
import { db, schema } from '@/db';
import { AppError } from '@/lib/errors';
import { etaMinutesFor } from '@/lib/geo';
import { checkDishForProfile, effectiveAllergens, normalizeAllergens, type DishLike } from '@/lib/guardrails';
import type {
  Dish,
  Restaurant,
} from '@/db/schema';
import type {
  GetMenuInput,
  GetMenuOutput,
  MenuItem,
  RestaurantResult,
  SearchRestaurantsInput,
  SearchRestaurantsOutput,
} from '@/lib/types';
import { getProfile, type UserProfile } from './profile';

function toDishLike(d: Dish): DishLike {
  return { id: d.id, name: d.name, description: d.description, vegType: d.vegType, jainFriendly: d.jainFriendly, allergens: d.allergens };
}

function norm(s: string | undefined | null): string {
  return (s ?? '').trim().toLowerCase();
}

function matchesCuisine(restaurantCuisine: string, wanted: string | undefined): boolean {
  const c = norm(restaurantCuisine);
  const w = norm(wanted);
  if (!w) return true;
  return c === w || c.includes(w) || w.includes(c);
}

function queryScore(restaurant: Restaurant, q: string | undefined): number {
  const query = norm(q);
  if (!query) return 0;
  const haystack = `${restaurant.name} ${restaurant.cuisine} ${restaurant.city}`.toLowerCase();
  const tokens = query.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return 0;
  let score = 0;
  for (const t of tokens) if (haystack.includes(t)) score += 1;
  // Exact full-string hit gets a bonus so "biryani" ranks the Biryani-cuisine places first.
  if (haystack.includes(query)) score += 0.5;
  return score;
}

/**
 * Search restaurants for the authenticated user.
 * Profile diet + allergens are always applied; tool arguments can only narrow further.
 * ETA is computed on read from the user's address (never stored on the restaurant).
 */
export async function searchRestaurants(userId: string, input: SearchRestaurantsInput): Promise<SearchRestaurantsOutput> {
  const profile: UserProfile = await getProfile(userId);
  const restaurants = await db.select().from(schema.restaurants).orderBy(asc(schema.restaurants.id));
  const allDishes = await db.select().from(schema.dishes).orderBy(asc(schema.dishes.id));

  const dishesByRestaurant = new Map<string, Dish[]>();
  for (const d of allDishes) {
    const list = dishesByRestaurant.get(d.restaurantId) ?? [];
    list.push(d);
    dishesByRestaurant.set(d.restaurantId, list);
  }

  const wantVegOnly = input.veg_only === true || profile.diet === 'veg' || profile.diet === 'jain';
  const wantJainOnly = input.jain_only === true || profile.diet === 'jain';
  const wantedCity = norm(input.city) || norm(profile.city);
  // Accept "bangalore" for "Bengaluru".
  const cityAliases: Record<string, string> = { bangalore: 'bengaluru', 'new delhi': 'delhi' };
  const cityWanted = cityAliases[wantedCity] ?? wantedCity;
  const limit = Math.min(Math.max(Math.trunc(input.limit ?? 10), 1), 50);

  const scored: Array<{ r: RestaurantResult; score: number; eta: number }> = [];

  for (const r of restaurants) {
    const rCity = cityAliases[norm(r.city)] ?? norm(r.city);
    if (cityWanted && rCity !== cityWanted) continue;
    if (!matchesCuisine(r.cuisine, input.cuisine)) continue;
    if (typeof input.min_rating === 'number' && r.rating < input.min_rating) continue;

    const score = queryScore(r, input.query);
    if (norm(input.query) && score <= 0) continue;

    const dishes = dishesByRestaurant.get(r.id) ?? [];
    let allowed = dishes.filter((d) => checkDishForProfile(profile, toDishLike(d)).ok);
    if (wantVegOnly) allowed = allowed.filter((d) => d.vegType === 'veg');
    if (wantJainOnly) {
      allowed = allowed.filter((d) => d.jainFriendly && checkDishForProfile({ diet: 'jain', allergens: [] }, toDishLike(d)).ok);
    }
    if (typeof input.max_price === 'number') allowed = allowed.filter((d) => d.price <= input.max_price!);
    // A restaurant with nothing this user can order is not a useful result.
    if (allowed.length === 0) continue;

    const eta = etaMinutesFor(r, profile);
    if (typeof input.max_eta_minutes === 'number' && eta > input.max_eta_minutes) continue;

    scored.push({
      score,
      eta,
      r: {
        id: r.id,
        name: r.name,
        cuisine: r.cuisine,
        rating: r.rating,
        eta_minutes: eta,
        delivery_fee: r.deliveryFee,
        min_order: r.minOrder,
        is_open: r.isOpen,
        veg: r.hasVeg,
        jain_friendly: r.hasJain,
      },
    });
  }

  scored.sort((a, b) => {
    if (norm(input.query) && b.score !== a.score) return b.score - a.score;
    if (a.r.is_open !== b.r.is_open) return a.r.is_open ? -1 : 1;
    if (b.r.rating !== a.r.rating) return b.r.rating - a.r.rating;
    if (a.eta !== b.eta) return a.eta - b.eta;
    return a.r.id.localeCompare(b.r.id);
  });

  return { restaurants: scored.slice(0, limit).map((s) => s.r) };
}

/**
 * Menu for one restaurant, filtered to what this user may order:
 * profile diet + profile allergens + the optional narrowing arguments.
 */
export async function getMenu(userId: string, input: GetMenuInput): Promise<GetMenuOutput> {
  const profile = await getProfile(userId);
  const restaurantId = (input.restaurant_id ?? '').trim();
  if (!restaurantId) throw new AppError('NOT_FOUND', 'restaurant_id is required.');

  const [restaurant] = await db.select().from(schema.restaurants).where(eq(schema.restaurants.id, restaurantId)).limit(1);
  if (!restaurant) throw new AppError('NOT_FOUND', `Restaurant ${restaurantId} was not found.`);

  const dishRows = await db.select().from(schema.dishes).where(eq(schema.dishes.restaurantId, restaurantId)).orderBy(asc(schema.dishes.id));

  const exclude = new Set<string>([...profile.allergens, ...normalizeAllergens(input.exclude_allergens ?? [])]);
  const narrowedProfile = { diet: profile.diet, allergens: Array.from(exclude) };

  const wantVegOnly = input.veg_only === true;
  const wantJainOnly = input.jain_only === true || profile.diet === 'jain';

  const items: MenuItem[] = [];
  for (const d of dishRows) {
    const like = toDishLike(d);
    if (!checkDishForProfile(narrowedProfile, like).ok) continue;
    if (wantVegOnly && d.vegType !== 'veg') continue;
    if (wantJainOnly && !(d.jainFriendly && checkDishForProfile({ diet: 'jain', allergens: [] }, like).ok)) continue;
    items.push({
      id: d.id,
      name: d.name,
      description: d.description,
      price: d.price,
      veg: d.vegType === 'veg',
      jain_friendly: d.jainFriendly,
      spice_level: d.spiceLevel,
      allergens: effectiveAllergens(like),
      prep_time_minutes: d.prepMinutes,
      available: d.available,
    });
  }

  return { restaurant_id: restaurant.id, restaurant_name: restaurant.name, items };
}
