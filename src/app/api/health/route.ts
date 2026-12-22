import { sql } from 'drizzle-orm';
import { db } from '@/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const result = await db.execute(sql`select count(*)::int as restaurants from restaurants`);
    const rows = (result as unknown as { rows: Array<{ restaurants: number }> }).rows ?? [];
    return Response.json({ ok: true, restaurants: rows[0]?.restaurants ?? 0, time: new Date().toISOString() });
  } catch (err) {
    console.error('[health] db error', err);
    return Response.json({ ok: false, error: 'database_unreachable' }, { status: 503 });
  }
}
