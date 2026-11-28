import { sql } from 'drizzle-orm';

import { requestCounters } from './schema/requests.js';

import type { Database, Transaction } from './tenant.js';

/**
 * Allocates the next human-facing request code for a tenant (P5-T2).
 *
 * `REQ-000123`, sequential per tenant, never reused. The counter is a row that is
 * incremented inside the caller's transaction:
 *
 * ```sql
 * insert into request_counters (tenant_id, last_value) values ($1, 1)
 * on conflict (tenant_id) do update set last_value = request_counters.last_value + 1
 * returning last_value
 * ```
 *
 * That single statement is atomic under concurrency — two simultaneous inserts
 * serialise on the row and receive different numbers — and because `last_value`
 * only moves forward, deleting a request never frees its code. A code that has
 * been printed, emailed, or read out over the phone must still mean the same
 * request a year later.
 *
 * Must run inside a transaction that already set the tenant context (RLS applies
 * to this table like any other).
 */
export async function nextRequestCode(tx: Transaction, tenantId: string): Promise<string> {
  const [row] = await tx
    .insert(requestCounters)
    .values({ tenantId, lastValue: 1 })
    .onConflictDoUpdate({
      target: requestCounters.tenantId,
      set: { lastValue: sql`${requestCounters.lastValue} + 1` },
    })
    .returning({ lastValue: requestCounters.lastValue });

  if (!row) throw new Error('nextRequestCode: the counter row was not returned');

  return `REQ-${String(row.lastValue).padStart(6, '0')}`;
}

/**
 * Reads the current counter without advancing it.
 *
 * Used by tests and by the future demo-seed script; nothing in the request path
 * calls it, because reading a counter and then using it later is how two requests
 * get one code.
 */
export async function peekRequestCounter(db: Database, tenantId: string): Promise<number> {
  const [row] = await db
    .select({ lastValue: requestCounters.lastValue })
    .from(requestCounters)
    .where(sql`${requestCounters.tenantId} = ${tenantId}`);

  return row?.lastValue ?? 0;
}
