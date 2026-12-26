import { NextRequest } from 'next/server';
import { authenticateRequest, errorResponse, readJson, unauthorized } from '@/lib/api-auth';
import { createGroupOrder } from '@/lib/service/group-orders';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** POST /api/group-orders  { title?: string } — creates a shareable group order link. */
export async function POST(req: NextRequest) {
  const auth = await authenticateRequest(req);
  if (!auth) return unauthorized();
  const body = await readJson(req);
  try {
    const title = typeof body.title === 'string' ? body.title : undefined;
    const group = await createGroupOrder(auth.user.id, title);
    return Response.json(group, { status: 201, headers: { 'cache-control': 'no-store' } });
  } catch (err) {
    return errorResponse(err, 'group-orders/create');
  }
}
