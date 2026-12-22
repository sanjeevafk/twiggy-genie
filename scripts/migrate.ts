import 'dotenv/config';
import path from 'node:path';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { db, getPool } from '../src/db';

async function main() {
  const folder = path.join(process.cwd(), 'drizzle');
  await migrate(db, { migrationsFolder: folder });
  console.log('migrations applied');
  await getPool().end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
