import { eq } from 'drizzle-orm';
import { db, schema } from '@/db';
import { AppError } from '@/lib/errors';
import { normalizeAllergens, type Diet } from '@/lib/guardrails';

export interface UserProfile {
  userId: string;
  email: string;
  name: string | null;
  address: string;
  city: string;
  lat: number;
  lng: number;
  diet: Diet;
  allergens: string[];
  defaultBudget: number;
}

export async function getProfile(userId: string): Promise<UserProfile> {
  const rows = await db
    .select({ user: schema.users, profile: schema.profiles })
    .from(schema.users)
    .innerJoin(schema.profiles, eq(schema.profiles.userId, schema.users.id))
    .where(eq(schema.users.id, userId))
    .limit(1);
  const row = rows[0];
  if (!row) throw new AppError('NOT_FOUND', 'User profile not found.');
  return {
    userId: row.user.id,
    email: row.user.email,
    name: row.user.name,
    address: row.profile.address,
    city: row.profile.city,
    lat: row.profile.lat,
    lng: row.profile.lng,
    diet: row.profile.diet as Diet,
    allergens: normalizeAllergens(row.profile.allergens),
    defaultBudget: row.profile.defaultBudget,
  };
}
