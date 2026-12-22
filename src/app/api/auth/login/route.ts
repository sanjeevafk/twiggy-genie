import { NextRequest } from 'next/server';
import { createSession, getUserByEmail, SESSION_COOKIE, SESSION_TTL_DAYS, verifyPassword } from '@/lib/auth';
import { errorResponse, readJson } from '@/lib/api-auth';
import { AppError } from '@/lib/errors';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const body = await readJson(req);
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!email || !password) throw new AppError('NOT_FOUND', 'email and password are required.');
    const user = await getUserByEmail(email);
    const ok = user ? await verifyPassword(password, user.passwordHash) : false;
    if (!user || !ok) {
      return Response.json({ error: { code: 'UNAUTHORIZED', message: 'Wrong email or password.' }, code: 'UNAUTHORIZED', message: 'Wrong email or password.' }, { status: 401 });
    }
    const { token } = await createSession(user.id);
    const res = Response.json({ user: { id: user.id, email: user.email, name: user.name } });
    res.headers.append(
      'set-cookie',
      `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL_DAYS * 24 * 3600}${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`,
    );
    return res;
  } catch (err) {
    return errorResponse(err, 'auth/login');
  }
}
