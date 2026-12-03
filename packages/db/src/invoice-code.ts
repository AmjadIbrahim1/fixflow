import { sql } from 'drizzle-orm';

import { invoiceCounters } from './schema/billing.js';

import type { Database, Transaction } from './tenant.js';

/**
 * Allocates the next invoice number for a tenant (P11-T2).
 *
 * The same one-statement counter as `nextRequestCode`: `insert … on conflict do
 * update … returning` is atomic under concurrency, and because `last_value` only
 * moves forward, voiding an invoice never frees a number that may already be on a
 * PDF or in a customer's inbox.
 *
 * Must run inside a transaction that already set the tenant context (RLS applies
 * to this table like any other).
 */
export async function nextInvoiceNumber(tx: Transaction, tenantId: string): Promise<string> {
  const [row] = await tx
    .insert(invoiceCounters)
    .values({ tenantId, lastValue: 1 })
    .onConflictDoUpdate({
      target: invoiceCounters.tenantId,
      set: { lastValue: sql`${invoiceCounters.lastValue} + 1` },
    })
    .returning({ lastValue: invoiceCounters.lastValue });

  if (!row) throw new Error('nextInvoiceNumber: the counter row was not returned');

  return `INV-${String(row.lastValue).padStart(6, '0')}`;
}

/** Reads the current counter without advancing it. Tests and future seeding only. */
export async function peekInvoiceCounter(db: Database, tenantId: string): Promise<number> {
  const [row] = await db
    .select({ lastValue: invoiceCounters.lastValue })
    .from(invoiceCounters)
    .where(sql`${invoiceCounters.tenantId} = ${tenantId}`);

  return row?.lastValue ?? 0;
}
