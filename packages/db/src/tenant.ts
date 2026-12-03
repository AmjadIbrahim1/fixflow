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

/**
 * Runs `fn` with **no tenant context** but with an identity context: the
 * membership rows belonging to `userId` become readable.
 *
 * This exists because of an ordering problem, not for convenience. Every
 * authenticated request starts by asking "which organization does this user
 * belong to?", and that question is answered by a row in `organization_members`
 * — a tenant-owned table. Without a tenant, row-level security returns nothing,
 * so the context needed to read the row would have to come from the row.
 *
 * `0006_self_membership_read.sql` adds one `FOR SELECT` policy keyed on
 * `app.current_user`, which this helper writes transaction-locally. The grant is
 * deliberately narrow:
 *
 *   - it is SELECT only, so no write can happen through it;
 *   - it matches `user_id`, so one user cannot read another's membership;
 *   - it is permissive alongside the isolation policy, so a tenant's own view of
 *     its members is unchanged.
 *
 * The tenant setting is cleared explicitly so the semantics do not depend on
 * whether a pooled connection happened to carry something over.
 */
export async function withUser<T>(
  db: Database,
  userId: string,
  fn: (tx: Transaction) => Promise<T>,
): Promise<T> {
  if (!userId || !isUuid(userId)) {
    throw new TenantContextMissingError(
      userId ? `User id is not a UUID: ${userId}` : 'User id is empty',
    );
  }

  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.current_tenant', '', true)`);
    await tx.execute(sql`select set_config('app.current_user', ${userId}, true)`);
    return fn(tx);
  });
}

/**
 * Runs `fn` with **no tenant context** but with an invitation-token context: the
 * one invitation row whose `token_hash` matches becomes readable.
 *
 * This exists for the same ordering reason `withUser` does (P10-T2). Accepting an
 * invitation happens before the person has a session or a membership, so the
 * tenant that owns the row is exactly what the lookup is trying to discover. A
 * tenant-owned table with no context returns nothing, which would make an
 * invitation impossible to accept.
 *
 * `0029` adds one `FOR SELECT` policy keyed on `app.invitation_token`, and the
 * grant is narrow on purpose:
 *
 *   - `SELECT` only, so no write can happen through it;
 *   - an exact match on a SHA-256 of a 256-bit token, so guessing is not a
 *     realistic path to a row;
 *   - one row at most, and it says nothing about the tenant beyond the
 *     organization's public name;
 *   - nothing at all when the setting is absent.
 *
 * The tenant setting is cleared explicitly, so the semantics do not depend on
 * whether a pooled connection carried something over.
 */
export async function withInvitationToken<T>(
  db: Database,
  tokenHash: string,
  fn: (tx: Transaction) => Promise<T>,
): Promise<T> {
  if (!/^[0-9a-f]{64}$/.test(tokenHash)) {
    throw new TenantContextMissingError(
      'Invitation token hash must be a 64-character lowercase hex digest',
    );
  }

  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.current_tenant', '', true)`);
    await tx.execute(sql`select set_config('app.invitation_token', ${tokenHash}, true)`);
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
