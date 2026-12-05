import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';

import { applyDatabaseRoles } from '../../src/database-roles.js';
import * as schema from '../../src/schema/index.js';

import type { Database } from '../../src/tenant.js';

const here = dirname(fileURLToPath(import.meta.url));

/**
 * The runtime role's password for a Throwaway container.
 *
 * A literal is correct here and only here: the container is deleted when the suite
 * ends, and the alternative — inventing a random password per run — would make the
 * connection string untraceable in a failure. Production has no default at all.
 */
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
  /** Superuser-ish owner connection: DDL allowed. */
  pool: Pool;
  db: Database;
  /** Connection string for the runtime role, for RLS-level tests. */
  appConnectionString: string;
  /** Empty every table between tests. */
  truncateAll: () => Promise<void>;
  close: () => Promise<void>;
}

/**
 * Tables that hold reference data seeded by migration rather than tenant data.
 *
 * They are excluded from `truncateAll` because they are identical in every test
 * and nothing under test mutates them: wiping the permission catalog would mean
 * every RBAC test had to re-seed it, and a test that forgot would fail on a
 * foreign key instead of on the behaviour it claims to check.
 */
const PRESERVED_TABLES = new Set(['__drizzle_migrations', 'permissions']);

/** Every table a test may write to, in an order safe for a single TRUNCATE. */
async function listPublicTables(pool: Pool): Promise<string[]> {
  const { rows } = await pool.query<{ tablename: string }>(
    `select tablename from pg_tables where schemaname = 'public'`,
  );
  return rows.map((row) => row.tablename).filter((name) => !PRESERVED_TABLES.has(name));
}

/**
 * Starts a disposable PostgreSQL container and applies every migration.
 *
 * Real Postgres rather than a mock: the behaviour under test — RLS policies,
 * composite foreign keys, transaction-local `set_config` — only exists in the
 * database. A mock would test the mock.
 *
 * The container is created once per test file and reused across cases in that
 * file; `truncateAll` provides per-test isolation without paying container
 * startup per case.
 */
export async function startTestDatabase(): Promise<TestDatabase> {
  let closed = false;
  const container = await new PostgreSqlContainer('postgres:17-alpine')
    .withDatabase('fixflow_test')
    .withUsername('fixflow_owner')
    .withPassword('test_password')
    .withStartupTimeout(120_000)
    .start();

  const ownerUrl = container.getConnectionUri();
  const pool = new Pool({ connectionString: ownerUrl, max: 5, connectionTimeoutMillis: 15_000 });
  const db = drizzle(pool, { schema });

  // Roles first (they have no default password any more), then the schema,
  // exactly as production runs. A test database that skipped the role step would
  // stop proving the grants the deployed database actually has.
  await applyDatabaseRoles(pool, { appPassword: APP_ROLE_PASSWORD });

  const sqlDir = join(here, '..', '..', 'sql');
  for (const file of readdirSync(sqlDir)
    .filter((name) => name.endsWith('.sql'))
    .sort()) {
    await pool.query(readFileSync(join(sqlDir, file), 'utf8'));
  }
  await migrate(db, { migrationsFolder: join(here, '..', '..', 'drizzle') });

  // Again after the schema exists: the catalogue is created by a migration and
  // inherits DML from the default privileges, so the revoke only bites here.
  await applyDatabaseRoles(pool, { appPassword: APP_ROLE_PASSWORD });

  const appHost = container.getHost();
  const appPort = container.getMappedPort(5432);
  const appConnectionString = `postgresql://fixflow_app:${APP_ROLE_PASSWORD}@${appHost}:${appPort}/fixflow_test`;

  return {
    container,
    pool,
    db,
    appConnectionString,

    truncateAll: async () => {
      // Re-listed on every call: a test may create its own fixture table after
      // the first truncate, and a cached list would leave that table's rows
      // behind — which then reads as cross-tenant leakage in later cases.
      const tables = await listPublicTables(pool);
      if (tables.length === 0) return;
      // One statement, so foreign keys never block the order.
      await pool.query(
        `truncate table ${tables.map((name) => `"${name}"`).join(', ')} restart identity cascade`,
      );
    },

    close: async () => {
      if (closed) return;
      closed = true;
      await pool.end();
      await stopTestContainer(container);
    },
  };
}
