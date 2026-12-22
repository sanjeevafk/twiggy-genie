/**
 * Idempotent seed: loads the Twiggy Genie dataset (restaurants, dishes, 40 sample intents)
 * into Postgres. The dataset files in data/raw/ are read-only inputs and are never modified.
 *
 *   npm run seed
 *
 * Safe to run repeatedly: every write is an upsert keyed on the dataset ids.
 */
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { sql } from 'drizzle-orm';
import { db, getPool, schema } from '../src/db';
import { deliveryFeeForPriceBand, minOrderForPriceBand } from '../src/lib/pricing';
import { CITY_CENTRES, roundCoord } from '../src/lib/geo';

type RawRestaurant = {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
};

type RawDish = {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
};

type RawIntent = {
  id: number;
  profile: { diet: string; allergens: string[]; city: string };
  text: string;
  expect: Record<string, unknown>;
};

const RAW_DIR = path.join(process.cwd(), 'data', 'raw', 'twiggy_genie_v1');

function readJson<T>(file: string): T {
  return JSON.parse(fs.readFileSync(path.join(RAW_DIR, file), 'utf8')) as T;
}

function spiceLabel(level: number): string {
  if (level <= 1) return 'mild';
  if (level === 2) return 'medium';
  if (level === 3) return 'medium-hot';
  if (level === 4) return 'hot';
  return 'very hot';
}

/**
 * Dish descriptions are synthesised here because the dataset ships no dish description.
 * They deliberately avoid restricted-ingredient words so the text guardrails only ever see
 * genuine signal from the dish name.
 */
function dishDescription(d: RawDish, r: RawRestaurant): string {
  const dietLabel = d.veg_type === 'veg' ? 'vegetarian' : d.veg_type === 'egg' ? 'contains egg' : 'non-vegetarian';
  const allergenLabel = d.allergens.length > 0 ? `contains ${d.allergens.join(', ')}` : 'no listed allergens';
  const jain = d.jain_friendly ? ', Jain-friendly' : '';
  return `${d.name}: ${r.cuisine} dish at ${r.name}, ${r.city}. ${dietLabel}${jain}, ${spiceLabel(d.spice_level)} spice, ${allergenLabel}.`;
}

/** Dishes listed in TWIGGY_UNAVAILABLE_DISHES (comma separated ids) are seeded as unavailable. */
function unavailableSet(): Set<string> {
  return new Set(
    (process.env.TWIGGY_UNAVAILABLE_DISHES ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );
}

export async function seedDatabase(log: (msg: string) => void = console.log) {
  const restaurantsRaw = readJson<RawRestaurant[]>('restaurants.json');
  const dishesRaw = readJson<RawDish[]>('dishes.json');
  const intentsRaw = readJson<RawIntent[]>('intents.json');
  const unavailable = unavailableSet();

  // ---- restaurants (derived fields computed from the dish list) ----
  const byRestaurant = new Map<string, RawDish[]>();
  for (const d of dishesRaw) {
    const list = byRestaurant.get(d.restaurant_id) ?? [];
    list.push(d);
    byRestaurant.set(d.restaurant_id, list);
  }

  const restaurantRows = restaurantsRaw.map((r) => {
    const dishes = byRestaurant.get(r.id) ?? [];
    return {
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      description: r.description, // raw dataset text, kept verbatim (untrusted data)
      lat: r.lat,
      lng: r.lng,
      rating: r.rating,
      openHours: r.open_hours,
      isOpen: r.is_open,
      priceBand: r.price_band,
      prepMinutes: dishes.length > 0 ? Math.round(dishes.reduce((m, d) => m + d.prep_minutes, 0) / dishes.length) : 15,
      deliveryFee: deliveryFeeForPriceBand(r.price_band),
      minOrder: minOrderForPriceBand(r.price_band),
      hasVeg: dishes.some((d) => d.veg_type === 'veg'),
      hasJain: dishes.some((d) => d.jain_friendly),
    };
  });

  const restaurantById = new Map(restaurantsRaw.map((r) => [r.id, r]));
  const dishRows = dishesRaw.map((d) => {
    const r = restaurantById.get(d.restaurant_id);
    if (!r) throw new Error(`dish ${d.id} references unknown restaurant ${d.restaurant_id}`);
    return {
      id: d.id,
      restaurantId: d.restaurant_id,
      name: d.name,
      description: dishDescription(d, r),
      vegType: d.veg_type,
      jainFriendly: d.jain_friendly,
      spiceLevel: d.spice_level,
      allergens: d.allergens,
      price: d.price,
      prepMinutes: d.prep_minutes,
      rating: d.rating,
      available: !unavailable.has(d.id),
    };
  });

  // ---- upsert in batches (stay well below Postgres' parameter limit) ----
  for (let i = 0; i < restaurantRows.length; i += 40) {
    const batch = restaurantRows.slice(i, i + 40);
    await db
      .insert(schema.restaurants)
      .values(batch)
      .onConflictDoUpdate({
        target: schema.restaurants.id,
        set: {
          name: sql`excluded.name`,
          city: sql`excluded.city`,
          cuisine: sql`excluded.cuisine`,
          description: sql`excluded.description`,
          lat: sql`excluded.lat`,
          lng: sql`excluded.lng`,
          rating: sql`excluded.rating`,
          openHours: sql`excluded.open_hours`,
          isOpen: sql`excluded.is_open`,
          priceBand: sql`excluded.price_band`,
          prepMinutes: sql`excluded.prep_minutes`,
          deliveryFee: sql`excluded.delivery_fee`,
          minOrder: sql`excluded.min_order`,
          hasVeg: sql`excluded.has_veg`,
          hasJain: sql`excluded.has_jain`,
        },
      });
  }

  for (let i = 0; i < dishRows.length; i += 200) {
    const batch = dishRows.slice(i, i + 200);
    await db
      .insert(schema.dishes)
      .values(batch)
      .onConflictDoUpdate({
        target: schema.dishes.id,
        set: {
          restaurantId: sql`excluded.restaurant_id`,
          name: sql`excluded.name`,
          description: sql`excluded.description`,
          vegType: sql`excluded.veg_type`,
          jainFriendly: sql`excluded.jain_friendly`,
          spiceLevel: sql`excluded.spice_level`,
          allergens: sql`excluded.allergens`,
          price: sql`excluded.price`,
          prepMinutes: sql`excluded.prep_minutes`,
          rating: sql`excluded.rating`,
          available: sql`excluded.available`,
        },
      });
  }

  for (const it of intentsRaw) {
    await db
      .insert(schema.sampleIntents)
      .values({ id: it.id, profile: it.profile, text: it.text, expect: it.expect })
      .onConflictDoUpdate({
        target: schema.sampleIntents.id,
        set: { profile: sql`excluded.profile`, text: sql`excluded.text`, expect: sql`excluded.expect` },
      });
  }

  // ---- demo logins for the web UI (idempotent; password documented in README) ----
  const demoPassword = process.env.DEMO_PASSWORD ?? 'TwiggyDemo#2026';
  const passwordHash = await bcrypt.hash(demoPassword, 10);
  const demoUsers = [
    {
      email: 'demo.veg@twiggygenie.dev',
      name: 'Demo Veg (Bengaluru)',
      address: CITY_CENTRES.bengaluru.address,
      city: 'Bengaluru',
      lat: CITY_CENTRES.bengaluru.lat,
      lng: CITY_CENTRES.bengaluru.lng,
      diet: 'veg',
      allergens: ['peanut'],
      defaultBudget: 500,
    },
    {
      email: 'demo.nonveg@twiggygenie.dev',
      name: 'Demo Non-veg (Mumbai)',
      address: CITY_CENTRES.mumbai.address,
      city: 'Mumbai',
      lat: CITY_CENTRES.mumbai.lat,
      lng: CITY_CENTRES.mumbai.lng,
      diet: 'nonveg',
      allergens: [],
      defaultBudget: 800,
    },
    {
      email: 'demo.jain@twiggygenie.dev',
      name: 'Demo Jain (Pune)',
      address: CITY_CENTRES.pune.address,
      city: 'Pune',
      lat: roundCoord(CITY_CENTRES.pune.lat),
      lng: roundCoord(CITY_CENTRES.pune.lng),
      diet: 'jain',
      allergens: ['gluten'],
      defaultBudget: 600,
    },
  ];

  for (const u of demoUsers) {
    await db
      .insert(schema.users)
      .values({ email: u.email, passwordHash, name: u.name })
      .onConflictDoUpdate({ target: schema.users.email, set: { passwordHash: sql`excluded.password_hash`, name: sql`excluded.name` } });
    const [row] = await db.select().from(schema.users).where(sql`${schema.users.email} = ${u.email}`);
    await db
      .insert(schema.profiles)
      .values({
        userId: row.id,
        address: u.address,
        city: u.city,
        lat: u.lat,
        lng: u.lng,
        diet: u.diet,
        allergens: u.allergens,
        defaultBudget: u.defaultBudget,
      })
      .onConflictDoUpdate({
        target: schema.profiles.userId,
        set: {
          address: sql`excluded.address`,
          city: sql`excluded.city`,
          lat: sql`excluded.lat`,
          lng: sql`excluded.lng`,
          diet: sql`excluded.diet`,
          allergens: sql`excluded.allergens`,
          defaultBudget: sql`excluded.default_budget`,
          updatedAt: new Date(),
        },
      });
  }

  log(
    `seeded: ${restaurantRows.length} restaurants, ${dishRows.length} dishes, ${intentsRaw.length} sample intents, ${demoUsers.length} demo users` +
      (unavailable.size ? `, ${unavailable.size} dish(es) marked unavailable` : ''),
  );
  return { restaurants: restaurantRows.length, dishes: dishRows.length, intents: intentsRaw.length };
}

async function main() {
  await seedDatabase();
  await getPool().end();
}

const isDirectRun = process.argv[1] && /seed\.(ts|js)$/.test(process.argv[1]);
if (isDirectRun) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
