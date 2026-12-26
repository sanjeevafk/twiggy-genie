import { NextRequest } from 'next/server';
import { errorResponse } from '@/lib/api-auth';
import { getGroupOrder, listCityDishesForGroup } from '@/lib/service/group-orders';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/group-orders/[code]?q=... — public read for friends with the shared link. */
export async function GET(req: NextRequest, context: { params: Promise<{ code: string }> }) {
  const { code } = await context.params;
  try {
    const group = await getGroupOrder(code);
    const q = req.nextUrl.searchParams.get('q') ?? undefined;
    const dishes = await listCityDishesForGroup(group.city, q);
    return Response.json({ group, dishes }, { headers: { 'cache-control': 'no-store' } });
  } catch (err) {
    return errorResponse(err, 'group-orders/get');
  }
}
