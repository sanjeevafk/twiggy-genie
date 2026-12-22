import { NextRequest } from 'next/server';
import { createSession, SESSION_COOKIE, SESSION_TTL_DAYS } from '@/lib/auth';
import { errorResponse, readJson } from '@/lib/api-auth';
import { AppError } from '@/lib/errors';
import { createUserWithProfile } from '@/lib/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    if (process.env.ALLOW_SIGNUP === 'false') throw new AppError('NOT_FOUND', 'Signup is disabled on this deployment.');
    const body = await readJson(req);
    if (typeof body.email !== 'string' || typeof body.password !== 'string') {
      throw new AppError('NOT_FOUND', 'email and password are required.');
    }
    const { user, profile } = await createUserWithProfile({
      email: body.email,
      password: body.password,
      name: typeof body.name === 'string' ? body.name : null,
      diet: typeof body.diet === 'string' ? body.diet : '',
      allergens: Array.isArray(body.allergens) ? body.allergens.filter((a): a is string => typeof a === 'string') : [],
      city: typeof body.city === 'string' ? body.city : '',
      budget: body.budget as number | undefined,
    });
    const { token } = await createSession(user.id);
    const res = Response.json({ user: { id: user.id, email: user.email, name: user.name }, profile });
    res.headers.append(
      'set-cookie',
      `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL_DAYS * 24 * 3600}${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`,
    );
    return res;
  } catch (err) {
    return errorResponse(err, 'auth/signup');
  }
}
