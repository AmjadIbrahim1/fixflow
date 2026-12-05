import { readFile, readdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { applyDatabaseRoles, createDatabase, type Database } from '@fixflow/db';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';

/**
 * A disposable PostgreSQL instance for API integration tests.
 *
 * This file deliberately contains **wiring only**: the container settings, the
 * bootstrap order, and the truncation list. The SQL it applies (`sql/*.sql`) and
 * the migrations it runs (`drizzle/`) are the *same files* the product uses, read
 * from disk rather than copied. Test scaffolding that restates production DDL is
 * how a suite ends up passing against a schema nothing deploys.
 *
 * (It is not shared with `@fixflow/db`'s helper because that helper imports the
 * package's TypeScript sources, which this package's `rootDir` cannot include.
 * The runtime inputs — image, roles, `uuidv7()`, migrations — are identical.)
 */

const HERE = dirname(fileURLToPath(import.meta.url));
/** `<repo>/packages/db`, four levels up from `apps/api/test/helpers`. */
const DB_PACKAGE_ROOT = resolve(HERE, '../../../../packages/db');

const PRESERVED_TABLES = new Set(['__drizzle_migrations', 'permissions']);

const APP_ROLE_PASSWORD = 'fixflow_dev_password';

/**
 * Stops the disposable database, tolerating Docker's stop/remove race.
 *
 * Testcontainers sends `stop` and then `remove` without `force`. On a loaded
 * daemon the container can still be reported as running for a moment, and the
 * remove answers HTTP 409 ("stop the container before removing"), which Vitest
 * reports as a failed suite after every test in it passed. The stop already
 * happened, so a retry removes the now-stopped container; a container Ryuk
 * already reaped counts as closed.
 */
async function stopTestContainer(container: StartedPostgreSqlContainer): Promise<void> {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      await container.stop({ timeout: 10 });
      return;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/no such container|already (stopped|removed)/i.test(message)) return;
      const racing = /cannot remove container|container is running|HTTP code 409/i.test(message);
      if (!racing || attempt === 3) throw error;
      await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
    }
  }
}

export interface TestDatabase {
  container: StartedPostgreSqlContainer;
  pool: Pool;
  db: Database;
  /** Connection string for the unprivileged runtime role, i.e. one RLS applies to. */
  appConnectionString: string;
  truncateAll(): Promise<void>;
  close(): Promise<void>;
}

export async function startTestDatabase(): Promise<TestDatabase> {
  let closed = false;
  const container = await new PostgreSqlContainer('postgres:17-alpine')
    .withDatabase('fixflow_test')
    .withUsername('fixflow_owner')
    .withPassword('fixflow_owner_password')
    .withCommand(['postgres', '-c', 'fsync=off', '-c', 'synchronous_commit=off'])
    .start();

  const ownerConnectionString = container.getConnectionUri();

  // Bootstrap first: roles and `uuidv7()` must exist before any migration that
  // references them, exactly as in `pnpm migrate` — and the roles are created by
  // the **same function** the product uses, so a grant narrowed there is narrowed
  // in every suite too.
  const bootstrapPool = new Pool({ connectionString: ownerConnectionString, max: 1 });
  try {
    await applyDatabaseRoles(bootstrapPool, { appPassword: APP_ROLE_PASSWORD });

    const sqlDirectory = join(DB_PACKAGE_ROOT, 'sql');
    const files = (await readdir(sqlDirectory)).filter((name) => name.endsWith('.sql')).sort();
    for (const file of files) {
      await bootstrapPool.query(await readFile(join(sqlDirectory, file), 'utf8'));
    }
  } finally {
    await bootstrapPool.end();
  }

  const pool = new Pool({ connectionString: ownerConnectionString, max: 4 });
  const db = createDatabase(pool);

  await migrate(drizzle(pool), { migrationsFolder: join(DB_PACKAGE_ROOT, 'drizzle') });

  // Again after the schema exists (the catalogue is created by a migration and
  // inherits DML from `ALTER DEFAULT PRIVILEGES`), so the revoke bites here.
  await applyDatabaseRoles(pool, { appPassword: APP_ROLE_PASSWORD });

  const { port } = new URL(ownerConnectionString);
  const appConnectionString = `postgres://fixflow_app:${APP_ROLE_PASSWORD}@${container.getHost()}:${port}/fixflow_test`;

  // Prove the runtime role can actually connect before the suite relies on it.
  const appProbe = new Pool({ connectionString: appConnectionString, max: 1 });
  try {
    await appProbe.query('select 1');
  } finally {
    await appProbe.end();
  }

  return {
    container,
    pool,
    db,
    appConnectionString,
    async truncateAll() {
      const { rows } = await pool.query<{ tablename: string }>(
        `select tablename from pg_tables where schemaname = 'public'`,
      );
      const tables = rows
        .map((row) => row.tablename)
        .filter((name) => !PRESERVED_TABLES.has(name))
        .map((name) => `"public"."${name}"`);

      if (tables.length > 0) {
        await pool.query(`truncate table ${tables.join(', ')} restart identity cascade`);
      }
    },
    async close() {
      if (closed) return;
      closed = true;
      await pool.end();
      await stopTestContainer(container);
    },
  };
}
