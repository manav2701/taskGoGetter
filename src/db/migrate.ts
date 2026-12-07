import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SqlExecutor } from './pool.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function resolveMigrationsDir(): Promise<string> {
  // Works both in tsx (src/db/migrations) and compiled dist (where sql may live in src/db/migrations)
  const localDir = path.join(__dirname, 'migrations');
  try {
    await fs.access(localDir);
    return localDir;
  } catch {
    return path.resolve(process.cwd(), 'src', 'db', 'migrations');
  }
}

export async function runMigrations(db: SqlExecutor): Promise<string[]> {
  await db.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  const appliedRes = await db.query<{ version: string }>(
    'SELECT version FROM schema_migrations ORDER BY version ASC',
  );
  const applied = new Set(appliedRes.rows.map((r) => r.version));

  const dir = await resolveMigrationsDir();
  const files = (await fs.readdir(dir))
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const newlyApplied: string[] = [];
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = await fs.readFile(path.join(dir, file), 'utf8');
    await db.transaction(async (tx) => {
      if (tx.exec) {
        await tx.exec(sql);
      } else {
        await tx.query(sql);
      }
      await tx.query('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
    });
    newlyApplied.push(file);
  }

  return newlyApplied;
}
