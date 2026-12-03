import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { organizationMembers } from './memberships.js';
import { organizations } from './organizations.js';
import { workOrders } from './work-orders.js';

/**
 * A bill for a completed work order (P11-T1).
 *
 * Edge Q90 is a schema fact here: `work_order_id` is `NOT NULL`. An invoice that
 * does not name the job it pays for cannot be matched against a quote or a work
 * log, and "which job is this?" is not a question billing should answer by
 * memory. The composite foreign key makes the same point across tenants (R6): an
 * invoice in tenant A can never point at tenant B's work order.
 *
 * `invoice_number` is unique per tenant, not globally. Two organizations number
 * their bills independently, and a global sequence would leak how much the other
 * tenant bills or simply conflict over a customer's own numbering.
 *
 * The status and its timestamps are CHECKed together. A row that claims `issued`
 * with no issue time, or `void` with no reason, is a row nobody can audit — the
 * same rule the vendor quotes already follow. `total = subtotal + tax` is also a
 * database constraint, not a service courtesy: a money column that can disagree
 * with its parts will eventually do so.
 *
 * `tax_rate_basis_points` is an integer (1400 = 14.00%) and `tax` is CHECKed
 * against it using PostgreSQL's exact numeric arithmetic, so the rounding rule
 * from `@fixflow/shared` is enforced at the only layer that keeps the row. Money
 * is `numeric(12,2)` and reaches the wire as a decimal string.
 *
 * There is no soft delete: `void` is the business way to retire an invoice, and
 * it keeps the number, the lines, and the history visible. A deleted invoice
 * would break the one thing billing exists to preserve.
 */
export const invoices = pgTable(
  'invoices',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    /** The tenant's own series; never reused inside the tenant. */
    invoiceNumber: text('invoice_number').notNull(),
    /** Q90: always required, and always the same tenant as this row. */
    workOrderId: uuid('work_order_id').notNull(),
    /** Who drafted the bill; its payment audit is on `payments` (P11-T2). */
    createdByMemberId: uuid('created_by_member_id').notNull(),
    /** EGP is the only supported currency (D4 / edgeCases Q91). */
    currency: text('currency').notNull().default('EGP'),
    subtotal: numeric('subtotal', { precision: 12, scale: 2 }).notNull().default('0'),
    tax: numeric('tax', { precision: 12, scale: 2 }).notNull().default('0'),
    total: numeric('total', { precision: 12, scale: 2 }).notNull().default('0'),
    taxRateBasisPoints: integer('tax_rate_basis_points').notNull().default(0),
    status: text('status').notNull().default('draft'),
    version: integer('version').notNull().default(1),
    issuedAt: timestamp('issued_at', { withTimezone: true }),
    dueAt: timestamp('due_at', { withTimezone: true }),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    voidReason: text('void_reason'),
    /**
     * The issue snapshot (P11-T2, edgeCases Q93).
     *
     * On issue the rendered PDF is written to storage once, and these columns pin
     * the exact bytes: the key is where they live, the hash is how a later read
     * proves they were not replaced, and the size is the cheap sanity check.
     * `GET .../invoices/{id}/pdf` serves this file and never re-renders, so a
     * later change to the template, the organization's settings, or the invoice's
     * status cannot rewrite a document that was already handed to a customer.
     */
    issuedPdfKey: text('issued_pdf_key'),
    issuedPdfHash: text('issued_pdf_hash'),
    issuedPdfByteSize: integer('issued_pdf_byte_size'),
    issuedPdfCreatedAt: timestamp('issued_pdf_created_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'invoices_tenant_order_fk',
      columns: [table.tenantId, table.workOrderId],
      foreignColumns: [workOrders.tenantId, workOrders.id],
    }),
    foreignKey({
      name: 'invoices_tenant_creator_fk',
      columns: [table.tenantId, table.createdByMemberId],
      foreignColumns: [organizationMembers.tenantId, organizationMembers.id],
    }),
    check(
      'invoices_status_check',
      sql`${table.status} in ('draft', 'issued', 'partially_paid', 'paid', 'void')`,
    ),
    check('invoices_currency_egp', sql`${table.currency} = 'EGP'`),
    check('invoices_number_not_blank', sql`length(btrim(${table.invoiceNumber})) between 1 and 40`),
    check('invoices_version_positive', sql`${table.version} >= 1`),
    check(
      'invoices_totals_non_negative',
      sql`${table.subtotal} >= 0 and ${table.tax} >= 0 and ${table.total} >= 0`,
    ),
    check('invoices_total_is_sum', sql`${table.total} = ${table.subtotal} + ${table.tax}`),
    check('invoices_tax_rate_range', sql`${table.taxRateBasisPoints} between 0 and 10000`),
    check(
      'invoices_tax_matches_rate',
      sql`${table.tax} = round(${table.subtotal} * ${table.taxRateBasisPoints} / 10000.0, 2)`,
    ),
    // A draft has no issue time; an issued invoice must have one. A void may have
    // either, because it can be withdrawn before or after it was issued.
    check(
      'invoices_issued_matches_status',
      sql`${table.status} = 'void' or ((${table.status} in ('issued', 'partially_paid', 'paid')) = (${table.issuedAt} is not null))`,
    ),
    check(
      'invoices_void_matches_status',
      sql`((${table.status} = 'void') = (${table.voidedAt} is not null and ${table.voidReason} is not null and length(btrim(${table.voidReason})) between 1 and 500))`,
    ),
    check(
      'invoices_due_after_issue',
      sql`${table.dueAt} is null or ${table.issuedAt} is null or ${table.dueAt} >= ${table.issuedAt}`,
    ),
    /**
     * An issued invoice has its issue snapshot; a draft has none.
     *
     * A void may have either: it can be withdrawn before issue (no document) or
     * after issue (the document stays, and is exactly what was handed out).
     */
    check(
      'invoices_pdf_matches_status',
      sql`case
        when ${table.status} in ('issued', 'partially_paid', 'paid')
          then ${table.issuedPdfKey} is not null
            and ${table.issuedPdfHash} is not null
            and ${table.issuedPdfByteSize} > 0
            and ${table.issuedPdfCreatedAt} is not null
        when ${table.status} = 'draft'
          then ${table.issuedPdfKey} is null
            and ${table.issuedPdfHash} is null
            and ${table.issuedPdfByteSize} is null
            and ${table.issuedPdfCreatedAt} is null
        else true
      end`,
    ),
    check(
      'invoices_pdf_snapshot_shape',
      sql`(${table.issuedPdfKey} is null or length(${table.issuedPdfKey}) between 1 and 300)
        and (${table.issuedPdfHash} is null or ${table.issuedPdfHash} ~ '^[0-9a-f]{64}$')
        and (${table.issuedPdfByteSize} is null or ${table.issuedPdfByteSize} between 1 and 50000000)`,
    ),
    // Parent side of the line/payment composite FKs, and the tenant's numbering.
    unique('invoices_tenant_id_unique').on(table.tenantId, table.id),
    unique('invoices_tenant_number_unique').on(table.tenantId, table.invoiceNumber),
    /**
     * One live bill per job. A voided invoice frees the job for its replacement —
     * that is the correction path the product documents — but two active invoices
     * for one work order would bill the tenant twice.
     */
    uniqueIndex('invoices_active_order_unique')
      .on(table.tenantId, table.workOrderId)
      .where(sql`status <> 'void'`),
    index('invoices_tenant_status_created_idx').on(table.tenantId, table.status, table.createdAt),
    index('invoices_tenant_order_idx').on(table.tenantId, table.workOrderId),
  ],
);

/**
 * One priced row on an invoice (P11-T1).
 *
 * The description is what the bill prints; `amount` is the line's own money. An
 * invoice's `subtotal` is their sum, computed by `computeInvoiceTotals`, and the
 * database's `total = subtotal + tax` check keeps the invoice honest even if a
 * caller assembles the parts itself.
 *
 * Lines are not soft-deleted: a sent invoice is a document. Removing a line from
 * a draft is a `DELETE`; correcting an issued invoice is a `void` plus a new one.
 */
export const invoiceLines = pgTable(
  'invoice_lines',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    invoiceId: uuid('invoice_id').notNull(),
    description: text('description').notNull(),
    amount: numeric('amount', { precision: 12, scale: 2 }).notNull(),
    position: integer('position').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'invoice_lines_tenant_invoice_fk',
      columns: [table.tenantId, table.invoiceId],
      foreignColumns: [invoices.tenantId, invoices.id],
    }).onDelete('cascade'),
    check(
      'invoice_lines_description_not_blank',
      sql`length(btrim(${table.description})) between 1 and 300`,
    ),
    check(
      'invoice_lines_amount_range',
      sql`${table.amount} >= 0 and ${table.amount} < 10000000000`,
    ),
    check('invoice_lines_position_non_negative', sql`${table.position} >= 0`),
    index('invoice_lines_tenant_invoice_position_idx').on(
      table.tenantId,
      table.invoiceId,
      table.position,
    ),
  ],
);

/**
 * Money received against an invoice (P11-T1).
 *
 * A payment is a fact, not a state: the invoice's `paid`/`partially_paid` status
 * is derived from the sum of these rows by the service. There is no gateway (D4),
 * so `method` is how the money actually arrived — cash at the desk, a bank
 * transfer, or a cheque — and `reference` is the bank/cheque number when there is
 * one.
 *
 * Amounts are positive; a refund or a correction is a separate document, not a
 * negative payment that quietly nets the total to zero.
 */
export const payments = pgTable(
  'payments',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    invoiceId: uuid('invoice_id').notNull(),
    amount: numeric('amount', { precision: 12, scale: 2 }).notNull(),
    /** Who recorded this receipt. Part of the audit, not a convenience field. */
    recordedByMemberId: uuid('recorded_by_member_id').notNull(),
    method: text('method').notNull(),
    reference: text('reference'),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'payments_tenant_invoice_fk',
      columns: [table.tenantId, table.invoiceId],
      foreignColumns: [invoices.tenantId, invoices.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'payments_tenant_recorder_fk',
      columns: [table.tenantId, table.recordedByMemberId],
      foreignColumns: [organizationMembers.tenantId, organizationMembers.id],
    }),
    check('payments_method_check', sql`${table.method} in ('cash', 'bank_transfer', 'cheque')`),
    check('payments_amount_range', sql`${table.amount} > 0 and ${table.amount} < 10000000000`),
    check(
      'payments_reference_length',
      sql`${table.reference} is null or length(btrim(${table.reference})) between 1 and 100`,
    ),
    index('payments_tenant_invoice_received_idx').on(
      table.tenantId,
      table.invoiceId,
      table.receivedAt,
    ),
  ],
);

/**
 * A per-tenant counter for the invoice number (`INV-000001`).
 *
 * The same argument as `request_counters`: `(tenant, invoice_number)` is unique
 * and a number that appeared on a printed PDF must never be reused, so the series
 * is a row that only moves forward. The allocator (`nextInvoiceNumber`) increments
 * it inside the caller's transaction.
 */
export const invoiceCounters = pgTable(
  'invoice_counters',
  {
    tenantId: uuid('tenant_id')
      .primaryKey()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    lastValue: bigint('last_value', { mode: 'number' }).notNull().default(0),
  },
  (table) => [check('invoice_counters_last_value_non_negative', sql`${table.lastValue} >= 0`)],
);

export type Invoice = typeof invoices.$inferSelect;
export type NewInvoice = typeof invoices.$inferInsert;
export type InvoiceLine = typeof invoiceLines.$inferSelect;
export type NewInvoiceLine = typeof invoiceLines.$inferInsert;
export type Payment = typeof payments.$inferSelect;
export type NewPayment = typeof payments.$inferInsert;
export type InvoiceCounter = typeof invoiceCounters.$inferSelect;
