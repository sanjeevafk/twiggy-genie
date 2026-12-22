import { NextRequest } from 'next/server';
import { authenticateRequest, errorResponse, unauthorized } from '@/lib/api-auth';
import { viewCart } from '@/lib/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/cart -> { items, subtotal, delivery_fee, taxes, total, budget, over_budget } */
export async function GET(req: NextRequest) {
  const auth = await authenticateRequest(req);
  if (!auth) return unauthorized();
  try {
    return Response.json(await viewCart(auth.user.id), { headers: { 'cache-control': 'no-store' } });
  } catch (err) {
    return errorResponse(err, 'cart');
  }
}
