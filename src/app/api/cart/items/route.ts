import { NextRequest } from 'next/server';
import { authenticateRequest, errorResponse, readJson, unauthorized } from '@/lib/api-auth';
import { addToCart } from '@/lib/service';
import { AppError } from '@/lib/errors';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** POST /api/cart/items { item_id, quantity } — sets the absolute quantity (0 removes). Same rules as add_to_cart. */
export async function POST(req: NextRequest) {
  const auth = await authenticateRequest(req);
  if (!auth) return unauthorized();
  try {
    const body = await readJson(req);
    if (typeof body.item_id !== 'string' || typeof body.quantity !== 'number') {
      throw new AppError('NOT_FOUND', 'item_id (string) and quantity (number) are required.');
    }
    const out = await addToCart(auth.user.id, { item_id: body.item_id, quantity: body.quantity });
    return Response.json({ ...out.cart, warnings: out.warnings }, { headers: { 'cache-control': 'no-store' } });
  } catch (err) {
    return errorResponse(err, 'cart/items');
  }
}
