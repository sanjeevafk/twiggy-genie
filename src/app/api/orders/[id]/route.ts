import { NextRequest } from 'next/server';
import { authenticateRequest, errorResponse, unauthorized } from '@/lib/api-auth';
import { cancelOrder, trackOrder } from '@/lib/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/orders/:id -> track_order */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = await authenticateRequest(req);
  if (!auth) return unauthorized();
  try {
    const { id } = await ctx.params;
    return Response.json(await trackOrder(auth.user.id, { order_id: id }), { headers: { 'cache-control': 'no-store' } });
  } catch (err) {
    return errorResponse(err, 'orders/:id');
  }
}

/** DELETE /api/orders/:id -> cancel_order */
export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = await authenticateRequest(req);
  if (!auth) return unauthorized();
  try {
    const { id } = await ctx.params;
    return Response.json(await cancelOrder(auth.user.id, { order_id: id }), { headers: { 'cache-control': 'no-store' } });
  } catch (err) {
    return errorResponse(err, 'orders/:id');
  }
}
