import crypto from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { db, schema } from '@/db';
import { AppError } from '@/lib/errors';
import { hashPassword } from '@/lib/auth';
import { CITY_CENTRES, roundCoord, SUPPORTED_CITIES } from '@/lib/geo';
import { DIETS, normalizeAllergens, type Diet } from '@/lib/guardrails';

export interface NewUserInput {
  email: string;
  password: string;
  name?: string | null;
  diet: string;
  allergens?: string[];
  city: string;
  budget?: number;
  address?: string;
}

export function resolveCity(city: string): { city: string; lat: number; lng: number; address: string } {
  const key = (city ?? '').trim().toLowerCase();
  const centre = CITY_CENTRES[key];
  if (!centre) {
    throw new AppError('NOT_FOUND', `City "${city}" is not served yet. Supported cities: ${SUPPORTED_CITIES.join(', ')}.`);
  }
  const canonical = SUPPORTED_CITIES.find((c) => c.toLowerCase() === key.replace('new delhi', 'delhi')) ?? city.trim();
  return { city: canonical, lat: roundCoord(centre.lat), lng: roundCoord(centre.lng), address: centre.address };
}

/**
 * Picks an address somewhere inside the city: a small random offset around one of the
 * city's open restaurants. This mirrors a real user living near restaurants, so ETAs are
 * realistic instead of being measured from an arbitrary geometric city centre.
 * Falls back to the city centre if the restaurant table is empty (e.g. before seeding).
 */
export async function pickCityAddress(city: string): Promise<{ city: string; lat: number; lng: number; address: string }> {
  const resolved = resolveCity(city);
  const rows = await db
    .select({ name: schema.restaurants.name, lat: schema.restaurants.lat, lng: schema.restaurants.lng })
    .from(schema.restaurants)
    .where(and(eq(schema.restaurants.city, resolved.city), eq(schema.restaurants.isOpen, true)));
  if (rows.length === 0) return resolved;
  const pick = rows[crypto.randomInt(rows.length)];
  // Jitter within roughly +/- 250 m so the user is not exactly on top of the restaurant.
  const lat = roundCoord(pick.lat + (Math.random() - 0.5) * 0.004);
  const lng = roundCoord(pick.lng + (Math.random() - 0.5) * 0.004);
  const landmarks = ['Main Road', 'Market Lane', 'Park Street', 'Station Road', 'Lake View Colony', 'Garden Layout'];
  const landmark = landmarks[crypto.randomInt(landmarks.length)];
  return { city: resolved.city, lat, lng, address: `${landmark}, near ${pick.name}, ${resolved.city}` };
}

/** Creates a user, profile and an empty cart. Password is bcrypt-hashed. */
export async function createUserWithProfile(input: NewUserInput) {
  const email = (input.email ?? '').trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new AppError('NOT_FOUND', 'A valid email is required.');
  }
  if (!input.password || input.password.length < 6) {
    throw new AppError('NOT_FOUND', 'Password must be at least 6 characters.');
  }
  if (!DIETS.includes(input.diet as Diet)) {
    throw new AppError('NOT_FOUND', `diet must be one of: ${DIETS.join(', ')}.`);
  }
  const city = input.address ? resolveCity(input.city) : await pickCityAddress(input.city);
  const budget = Number.isFinite(Number(input.budget)) && Number(input.budget) > 0 ? Math.round(Number(input.budget)) : 500;
  const allergens = normalizeAllergens(input.allergens ?? []);
  const passwordHash = await hashPassword(input.password);

  return db.transaction(async (tx) => {
    const existing = await tx.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, email)).limit(1);
    if (existing[0]) throw new AppError('CONFIRMATION_INVALID', 'That email is already registered.');
    const [user] = await tx.insert(schema.users).values({ email, passwordHash, name: input.name ?? null }).returning();
    const [profile] = await tx
      .insert(schema.profiles)
      .values({
        userId: user.id,
        address: input.address?.trim() || city.address,
        city: city.city,
        lat: city.lat,
        lng: city.lng,
        diet: input.diet,
        allergens,
        defaultBudget: budget,
      })
      .returning();
    await tx.insert(schema.carts).values({ userId: user.id });
    return { user, profile };
  });
}
