import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema';

/**
 * One pooled connection per server process. Cached on globalThis so Next.js dev
 * hot-reloads and serverless warm invocations reuse the same pool.
 */
const globalForDb = globalThis as unknown as { __twiggyPool?: Pool };

export function getPool(): Pool {
  if (!globalForDb.__twiggyPool) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error('DATABASE_URL is not set');
    globalForDb.__twiggyPool = new Pool({
      connectionString,
      max: 4,
      idleTimeoutMillis: 20_000,
      connectionTimeoutMillis: 10_000,
    });
  }
  return globalForDb.__twiggyPool;
}

export const db = drizzle(getPool(), { schema });
export type Db = typeof db;
export { schema };
