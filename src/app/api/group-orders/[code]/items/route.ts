import { NextRequest } from 'next/server';
import { errorResponse, readJson } from '@/lib/api-auth';
import { addGroupOrderItem } from '@/lib/service/group-orders';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** POST /api/group-orders/[code]/items — friends add/update/remove items by name. */
export async function POST(req: NextRequest, context: { params: Promise<{ code: string }> }) {
  const { code } = await context.params;
  const body = await readJson(req);
  try {
    const group = await addGroupOrderItem(code, {
      friend_name: typeof body.friend_name === 'string' ? body.friend_name : '',
      item_id: typeof body.item_id === 'string' ? body.item_id : '',
      quantity: Number(body.quantity ?? 1),
    });
    return Response.json(group, { headers: { 'cache-control': 'no-store' } });
  } catch (err) {
    return errorResponse(err, 'group-orders/items');
  }
}
