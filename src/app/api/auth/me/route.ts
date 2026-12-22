import { NextRequest } from 'next/server';
import { authenticateRequest, unauthorized } from '@/lib/api-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const auth = await authenticateRequest(req);
  if (!auth) return unauthorized();
  return Response.json({ user: auth.user, profile: auth.profile }, { headers: { 'cache-control': 'no-store' } });
}
