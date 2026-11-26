import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { config as loadDotenv } from 'dotenv';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';

/**
 * Migration runner.
 *
 * Two stages, in a fixed order:
 * 1. `sql/00*.sql` — bootstrap: roles and the `uuidv7()` function. These must
 *    exist before any table that uses them is created. Every file is idempotent
 *    (`CREATE ... IF NOT EXISTS`, `CREATE OR REPLACE`), so re-running is safe.
 * 2. Drizzle migrations from `./drizzle` — the schema itself, applied in order
 *    and recorded in the migration journal so each runs exactly once.
 *
 * Connects as the **owner** role: it needs DDL rights. The runtime role must
 * never be able to alter the schema.
 */
const here = dirname(fileURLToPath(import.meta.url));

function bootstrapSqlDir(): string {
  // Works from both src/ (tsx) and dist/ (node): the sql folder is a sibling of
  // the package root, two levels up from either location.
  return join(here, '..', 'sql');
}

async function applyBootstrapSql(pool: Pool): Promise<string[]> {
  const dir = bootstrapSqlDir();
  const files = readdirSync(dir)
    .filter((name) => name.endsWith('.sql'))
    .sort();

  for (const file of files) {
    const content = readFileSync(join(dir, file), 'utf8');
    await pool.query(content);
  }

  return files;
}

async function main(): Promise<void> {
  const envPath = join(here, '..', '..', '..', '.env');
  loadDotenv({ path: envPath, quiet: true });

  const connectionString = process.env['DATABASE_URL'];
  if (!connectionString) {
    throw new Error('DATABASE_URL is required to run migrations');
  }

  const pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 10_000 });

  try {
    const applied = await applyBootstrapSql(pool);
    console.warn(`[migrate] bootstrap sql applied: ${applied.join(', ') || 'none'}`);

    const db = drizzle(pool);
    await migrate(db, { migrationsFolder: join(here, '..', 'drizzle') });
    console.warn('[migrate] drizzle migrations applied');
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error('[migrate] failed:', error);
  process.exit(1);
});
