import { NextRequest } from 'next/server';
import { authenticateRequest, errorResponse, readJson, unauthorized } from '@/lib/api-auth';
import { AppError } from '@/lib/errors';
import { listOrders, placeOrder } from '@/lib/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/orders -> order history for the signed-in user */
export async function GET(req: NextRequest) {
  const auth = await authenticateRequest(req);
  if (!auth) return unauthorized();
  try {
    return Response.json({ orders: await listOrders(auth.user.id) }, { headers: { 'cache-control': 'no-store' } });
  } catch (err) {
    return errorResponse(err, 'orders');
  }
}

/** POST /api/orders { confirmation_id } — same rules as place_order. */
export async function POST(req: NextRequest) {
  const auth = await authenticateRequest(req);
  if (!auth) return unauthorized();
  try {
    const body = await readJson(req);
    if (typeof body.confirmation_id !== 'string') {
      throw new AppError('CONFIRMATION_REQUIRED', 'confirmation_id is required. Call POST /api/orders/preview first.');
    }
    return Response.json(await placeOrder(auth.user.id, { confirmation_id: body.confirmation_id }), { headers: { 'cache-control': 'no-store' } });
  } catch (err) {
    return errorResponse(err, 'orders');
  }
}
