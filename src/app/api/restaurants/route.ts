import { NextRequest } from 'next/server';
import { authenticateRequest, errorResponse, unauthorized } from '@/lib/api-auth';
import { searchRestaurants } from '@/lib/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/restaurants?city=&cuisine=&query=&veg_only=&jain_only=&max_price=&min_rating=&max_eta_minutes=&limit= */
export async function GET(req: NextRequest) {
  const auth = await authenticateRequest(req);
  if (!auth) return unauthorized();
  try {
    const sp = req.nextUrl.searchParams;
    const num = (k: string) => (sp.get(k) !== null && sp.get(k) !== '' ? Number(sp.get(k)) : undefined);
    const bool = (k: string) => (sp.get(k) === 'true' || sp.get(k) === '1' ? true : undefined);
    const out = await searchRestaurants(auth.user.id, {
      city: sp.get('city') ?? undefined,
      cuisine: sp.get('cuisine') ?? undefined,
      query: sp.get('query') ?? undefined,
      veg_only: bool('veg_only'),
      jain_only: bool('jain_only'),
      max_price: num('max_price'),
      min_rating: num('min_rating'),
      max_eta_minutes: num('max_eta_minutes'),
      limit: num('limit'),
    });
    return Response.json(out, { headers: { 'cache-control': 'no-store' } });
  } catch (err) {
    return errorResponse(err, 'restaurants');
  }
}
