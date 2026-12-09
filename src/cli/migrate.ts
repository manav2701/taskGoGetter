import 'dotenv/config';
import { createPgPool, PgExecutor } from '../db/pool.js';
import { runMigrations } from '../db/migrate.js';

async function main(): Promise<void> {
  const dbUrl = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
  if (!dbUrl) {
    throw new Error('Set DATABASE_URL_UNPOOLED or DATABASE_URL before running migrations');
  }

  const pool = createPgPool(dbUrl);
  try {
    const applied = await runMigrations(new PgExecutor(pool));
    if (applied.length === 0) {
      console.info('Database schema is already up to date.');
    } else {
      console.info(`Applied migrations: ${applied.join(', ')}`);
    }
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
