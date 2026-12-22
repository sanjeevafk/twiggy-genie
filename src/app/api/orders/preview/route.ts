import { NextRequest } from 'next/server';
import { authenticateRequest, errorResponse, unauthorized } from '@/lib/api-auth';
import { previewOrder } from '@/lib/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** POST /api/orders/preview -> { confirmation_id, expires_at, items, total, warnings, blocked_reasons } */
export async function POST(req: NextRequest) {
  const auth = await authenticateRequest(req);
  if (!auth) return unauthorized();
  try {
    return Response.json(await previewOrder(auth.user.id), { headers: { 'cache-control': 'no-store' } });
  } catch (err) {
    return errorResponse(err, 'orders/preview');
  }
}
