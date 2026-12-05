import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { config as loadDotenv } from 'dotenv';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';

import { applyDatabaseRoles, DEVELOPMENT_ROLE_PASSWORD } from './database-roles.js';

/**
 * Migration runner.
 *
 * Three stages, in a fixed order:
 * 1. **Roles and grants** (`database-roles.ts`) — the runtime role must exist
 *    before anything connects as it. Its password comes from `APP_ROLE_PASSWORD`,
 *    and the script refuses to run without one: the previous SQL file created a
 *    `LOGIN` role with a password committed to the repository, so every deploy
 *    published its own database credential.
 * 2. `sql/00*.sql` — bootstrap that is genuinely SQL: `uuidv7()`. Idempotent
 *    (`CREATE OR REPLACE`), so re-running is safe.
 * 3. Drizzle migrations from `./drizzle` — the schema itself, applied in order and
 *    recorded in the journal so each runs exactly once.
 *
 * Connects as the **owner** role: it needs DDL rights. The runtime role must never
 * be able to alter the schema.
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

  const appPassword = process.env['APP_ROLE_PASSWORD'] ?? '';
  if (appPassword === '') {
    throw new Error(
      'APP_ROLE_PASSWORD is required to create the runtime database role. Generate one and put it in .env (never in git).',
    );
  }

  const pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 10_000 });

  try {
    const roleOptions = {
      appPassword,
      ...(process.env['READONLY_ROLE_PASSWORD'] === undefined
        ? {}
        : { readonlyPassword: process.env['READONLY_ROLE_PASSWORD'] }),
      ...(process.env['DISCOVERY_ROLE_PASSWORD'] === undefined
        ? {}
        : { discoveryPassword: process.env['DISCOVERY_ROLE_PASSWORD'] }),
      production: process.env['NODE_ENV'] === 'production',
    };

    await applyDatabaseRoles(pool, roleOptions);
    console.warn(
      appPassword === DEVELOPMENT_ROLE_PASSWORD
        ? '[migrate] roles applied (development password — never use this outside a laptop)'
        : '[migrate] roles applied',
    );

    const applied = await applyBootstrapSql(pool);
    console.warn(`[migrate] bootstrap sql applied: ${applied.join(', ') || 'none'}`);

    const db = drizzle(pool);
    await migrate(db, { migrationsFolder: join(here, '..', 'drizzle') });
    console.warn('[migrate] drizzle migrations applied');

    // Again, now that the tables exist: the permission catalogue is created by a
    // migration and inherited DML from `ALTER DEFAULT PRIVILEGES`, so the write
    // that must not exist is granted after the first pass and removed here.
    await applyDatabaseRoles(pool, roleOptions);
    console.warn('[migrate] roles re-applied after migrations (catalogue writes revoked)');
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error('[migrate] failed:', error);
  process.exit(1);
});
