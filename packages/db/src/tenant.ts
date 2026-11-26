import { AppError, isUuid } from '@fixflow/shared';
import { sql } from 'drizzle-orm';

import type * as schema from './schema/index.js';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Pool, PoolClient } from 'pg';

export type Database = NodePgDatabase<typeof schema>;
export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

/**
 * Raised when tenant-scoped work is attempted without a usable tenant id.
 *
 * This is a programming error, not a client error: the tenant must be resolved
 * from the authenticated session before the repository layer is reached. It
 * surfaces as a 500 with a specific code so it is loud in logs and impossible
 * to mistake for "no data".
 */
export class TenantContextMissingError extends AppError {
  constructor(message = 'Tenant context is required for this operation') {
    super('TENANT_CONTEXT_MISSING', 500, message);
    this.name = 'TenantContextMissingError';
  }
}

/**
 * Runs `fn` inside a transaction with the tenant context set transaction-locally.
 *
 * Why a transaction and not a session setting:
 * `set_config(name, value, true)` scopes the value to the current transaction.
 * A session-scoped setting (`false`) survives on the connection after commit,
 * and node-postgres reuses pooled connections across requests — so the next
 * request on that connection would inherit the previous tenant's identity. That
 * is a cross-tenant data leak, silently. Every tenant-scoped query therefore
 * runs inside this helper, never directly on the pool.
 *
 * The tenant id is validated as a UUID before it reaches SQL: `set_config` takes
 * text, and a malformed value would otherwise fail later with a confusing
 * cast error inside the RLS policy.
 *
 * @param db     Drizzle instance bound to a pool.
 * @param tenantId Tenant UUID resolved from the session by the caller.
 * @param fn     Work to perform; receives the transaction-scoped handle.
 */
export async function withTenant<T>(
  db: Database,
  tenantId: string,
  fn: (tx: Transaction) => Promise<T>,
): Promise<T> {
  if (!tenantId || !isUuid(tenantId)) {
    throw new TenantContextMissingError(
      tenantId ? `Tenant id is not a UUID: ${tenantId}` : 'Tenant id is empty',
    );
  }

  return db.transaction(async (tx) => {
    // `true` = transaction-local. Non-negotiable: see the note above.
    await tx.execute(sql`select set_config('app.current_tenant', ${tenantId}, true)`);
    return fn(tx);
  });
}

/**
 * Runs `fn` with no tenant context.
 *
 * For genuinely global work only (the permissions catalog, cross-tenant
 * authentication lookups, health checks). Tenant-owned tables return zero rows
 * here and reject writes, which is the intended fail-closed behaviour — this is
 * not a way to bypass isolation.
 */
export async function withoutTenant<T>(
  db: Database,
  fn: (tx: Transaction) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    // Explicitly clear any context a reused connection might carry over.
    await tx.execute(sql`select set_config('app.current_tenant', '', true)`);
    return fn(tx);
  });
}

/** Minimal connectivity probe used by `/health/ready`. */
export async function pingDatabase(pool: Pool): Promise<void> {
  const client: PoolClient = await pool.connect();
  try {
    await client.query('select 1');
  } finally {
    client.release();
  }
}
