import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';

import * as schema from './schema/index.js';

import type { Database } from './tenant.js';

export interface CreatePoolOptions {
  connectionString: string;
  /** Max clients in the pool. Keep modest per process; the DB has a global cap. */
  max?: number;
  /** Close an idle client after this many ms. */
  idleTimeoutMillis?: number;
  /** Fail a connection attempt rather than hanging a request forever. */
  connectionTimeoutMillis?: number;
  /** `require` for managed Postgres that mandates TLS (Neon, most hosts). */
  ssl?: boolean | { rejectUnauthorized: boolean };
}

/**
 * Creates the PostgreSQL pool.
 *
 * Defaults are chosen so a stuck database fails fast instead of piling up
 * requests: a short connection timeout and a bounded pool. TLS is opt-in
 * because local Docker does not serve it.
 */
export function createPool(options: CreatePoolOptions): Pool {
  const {
    connectionString,
    max = 10,
    idleTimeoutMillis = 30_000,
    connectionTimeoutMillis = 10_000,
    ssl,
  } = options;

  return new Pool({
    connectionString,
    max,
    idleTimeoutMillis,
    connectionTimeoutMillis,
    ...(ssl !== undefined ? { ssl } : {}),
  });
}

/** Wraps a pool in a Drizzle instance with the full schema attached. */
export function createDatabase(pool: Pool): Database {
  return drizzle(pool, { schema });
}

export interface DatabaseBundle {
  pool: Pool;
  db: Database;
  close: () => Promise<void>;
}

/**
 * Builds the pool and the Drizzle handle together.
 *
 * The returned `close` drains the pool, which the process shutdown path calls so
 * in-flight queries finish instead of being severed mid-response.
 */
export function openDatabase(options: CreatePoolOptions): DatabaseBundle {
  const pool = createPool(options);
  const db = createDatabase(pool);

  return {
    pool,
    db,
    close: async () => {
      await pool.end();
    },
  };
}
