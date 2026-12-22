import 'server-only';
import { NextRequest } from 'next/server';
import { errorPayload, isAppError } from '@/lib/errors';
import { getUserByBearerToken, getUserBySessionToken, SESSION_COOKIE } from '@/lib/auth';

export interface AuthContext {
  user: { id: string; email: string; name: string | null };
  profile: { diet: string; allergens: string[]; city: string; defaultBudget: number; address: string };
  via: 'cookie' | 'bearer';
}

/**
 * REST authentication: session cookie (web app) or Authorization: Bearer <mcp token>.
 * Never redirects: API callers always get JSON.
 */
export async function authenticateRequest(req: NextRequest): Promise<AuthContext | null> {
  const authHeader = req.headers.get('authorization');
  if (authHeader) {
    const row = await getUserByBearerToken(authHeader);
    if (row?.profile) return { user: row.user, profile: row.profile, via: 'bearer' };
    return null;
  }
  const cookie = req.cookies.get(SESSION_COOKIE)?.value;
  const row = await getUserBySessionToken(cookie);
  if (row?.profile) return { user: row.user, profile: row.profile, via: 'cookie' };
  return null;
}

export function unauthorized() {
  return Response.json(
    { error: { code: 'UNAUTHORIZED', message: 'Sign in or send Authorization: Bearer <token>.' }, code: 'UNAUTHORIZED', message: 'Unauthorized' },
    { status: 401, headers: { 'cache-control': 'no-store' } },
  );
}

/** Maps AppError to its HTTP status + JSON error payload; anything else becomes a logged 500. */
export function errorResponse(err: unknown, scope: string): Response {
  if (isAppError(err)) {
    return Response.json(errorPayload(err), { status: err.httpStatus, headers: { 'cache-control': 'no-store' } });
  }
  console.error(`[${scope}] unexpected error`, err);
  return Response.json(
    { error: { code: 'INTERNAL_ERROR', message: 'Something went wrong on our side.' }, code: 'INTERNAL_ERROR', message: 'Internal error' },
    { status: 500, headers: { 'cache-control': 'no-store' } },
  );
}

export async function readJson(req: NextRequest): Promise<Record<string, unknown>> {
  try {
    const body = await req.json();
    return body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
