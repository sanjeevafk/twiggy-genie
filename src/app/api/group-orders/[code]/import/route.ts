import { NextRequest } from 'next/server';
import { authenticateRequest, errorResponse, unauthorized } from '@/lib/api-auth';
import { importGroupOrderToHostCart } from '@/lib/service/group-orders';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** POST /api/group-orders/[code]/import — host loads group items into their cart (with guardrails). */
export async function POST(req: NextRequest, context: { params: Promise<{ code: string }> }) {
  const auth = await authenticateRequest(req);
  if (!auth) return unauthorized();
  const { code } = await context.params;
  try {
    const result = await importGroupOrderToHostCart(auth.user.id, code);
    return Response.json(result, { headers: { 'cache-control': 'no-store' } });
  } catch (err) {
    return errorResponse(err, 'group-orders/import');
  }
}
