import crypto from 'node:crypto';
import { NextRequest } from 'next/server';
import { createMcpToken } from '@/lib/auth';
import { isAppError, errorPayload, AppError } from '@/lib/errors';
import { createUserWithProfile } from '@/lib/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/eval/token  (no auth)
 * Body: { "diet": "veg"|"jain"|"eggetarian"|"nonveg", "allergens": [...], "city": "...", "budget": 500 }
 * Creates a brand-new user with that profile and an address in that city (every call creates
 * a separate user) and returns { "token": "..." } for use as the /mcp bearer token.
 */
export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ error: { code: 'INVALID_REQUEST', message: 'Body must be JSON.' }, code: 'INVALID_REQUEST', message: 'Body must be JSON.' }, { status: 400 });
  }

  try {
    const diet = typeof body.diet === 'string' ? body.diet.trim().toLowerCase() : '';
    const allergens = Array.isArray(body.allergens) ? body.allergens.filter((a): a is string => typeof a === 'string') : [];
    const city = typeof body.city === 'string' ? body.city : '';
    const budget = body.budget === undefined || body.budget === null ? 500 : Number(body.budget);
    if (!diet) throw new AppError('NOT_FOUND', 'diet is required (veg, jain, eggetarian or nonveg).');
    if (!city.trim()) throw new AppError('NOT_FOUND', 'city is required.');
    if (body.allergens !== undefined && !Array.isArray(body.allergens)) throw new AppError('NOT_FOUND', 'allergens must be an array of strings.');
    if (!Number.isFinite(budget) || budget <= 0) throw new AppError('NOT_FOUND', 'budget must be a positive number of rupees.');

    const unique = crypto.randomUUID().slice(0, 12);
    const { user, profile } = await createUserWithProfile({
      email: `eval+${unique}@eval.twiggygenie.local`,
      password: crypto.randomBytes(18).toString('base64url'),
      name: `Eval ${city} ${diet}`,
      diet,
      allergens,
      city,
      budget,
    });
    const { token } = await createMcpToken(user.id, 'eval-token');

    return Response.json(
      {
        token,
        user_id: user.id,
        profile: {
          diet: profile.diet,
          allergens: profile.allergens,
          city: profile.city,
          address: profile.address,
          budget: profile.defaultBudget,
        },
      },
      { status: 200, headers: { 'cache-control': 'no-store' } },
    );
  } catch (err) {
    if (isAppError(err)) {
      const payload = errorPayload(err);
      return Response.json(payload, { status: err.httpStatus === 404 ? 400 : err.httpStatus, headers: { 'cache-control': 'no-store' } });
    }
    console.error('[eval/token] error', err);
    return Response.json({ error: { code: 'INTERNAL_ERROR', message: 'Could not create eval token.' } }, { status: 500 });
  }
}
