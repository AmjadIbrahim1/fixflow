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
  /**
   * Receives errors from *idle* clients, e.g. when the server restarts.
   *
   * These are not request failures and cannot be surfaced to a caller, so they
   * are forwarded for logging. Supplying a handler never makes the pool fail
   * requests differently; it only keeps the event from becoming fatal.
   */
  onIdleError?: (error: Error) => void;
}

/**
 * Creates the PostgreSQL pool.
 *
 * Defaults are chosen so a stuck database fails fast instead of piling up
 * requests: a short connection timeout and a bounded pool. TLS is opt-in
 * because local Docker does not serve it.
 *
 * An idle client whose connection drops emits `error` on the pool. Node treats
 * an `error` event with no listener as fatal, so a database restart would kill
 * the API process — a crash loop for something that should be a 503 from
 * `/health/ready` and a reconnect on the next query. The listener is attached
 * here rather than in the app so every consumer gets it.
 */
export function createPool(options: CreatePoolOptions): Pool {
  const {
    connectionString,
    max = 10,
    idleTimeoutMillis = 30_000,
    connectionTimeoutMillis = 10_000,
    ssl,
    onIdleError,
  } = options;

  const pool = new Pool({
    connectionString,
    max,
    idleTimeoutMillis,
    connectionTimeoutMillis,
    ...(ssl !== undefined ? { ssl } : {}),
  });

  // Always attach a listener. Node treats an `error` event on an EventEmitter
  // with no listener as fatal, so without this a database restart kills the API
  // process — a crash loop for something that should be a 503 from
  // `/health/ready` and a reconnect on the next query.
  pool.on('error', (error) => {
    onIdleError?.(error);
  });

  return pool;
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
