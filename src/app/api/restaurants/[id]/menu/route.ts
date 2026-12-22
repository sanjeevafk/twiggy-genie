import { NextRequest } from 'next/server';
import { authenticateRequest, errorResponse, unauthorized } from '@/lib/api-auth';
import { getMenu } from '@/lib/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/restaurants/R001/menu?veg_only=&jain_only=&exclude_allergens=peanut,dairy */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = await authenticateRequest(req);
  if (!auth) return unauthorized();
  try {
    const { id } = await ctx.params;
    const sp = req.nextUrl.searchParams;
    const exclude = sp.get('exclude_allergens');
    const out = await getMenu(auth.user.id, {
      restaurant_id: id,
      veg_only: sp.get('veg_only') === 'true' || sp.get('veg_only') === '1' ? true : undefined,
      jain_only: sp.get('jain_only') === 'true' || sp.get('jain_only') === '1' ? true : undefined,
      exclude_allergens: exclude ? exclude.split(',').map((s) => s.trim()).filter(Boolean) : undefined,
    });
    return Response.json(out, { headers: { 'cache-control': 'no-store' } });
  } catch (err) {
    return errorResponse(err, 'restaurants/menu');
  }
}
