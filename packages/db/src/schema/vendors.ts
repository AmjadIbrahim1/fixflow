import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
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
import { users } from './users.js';
import { workOrders } from './work-orders.js';

/**
 * An external firm the organization hires (P10-T4).
 *
 * A vendor is a *party*, not a member of staff: it has a company name, a person
 * to call, and — optionally — a user account that signs in and submits quotes.
 * Keeping it in its own table rather than as a `vendor` role on a membership is
 * what lets one firm serve two tenants with two independent records, and lets a
 * quote be addressed to the firm rather than to whoever answered the phone.
 *
 * `user_id` is the portal link. It is nullable because most vendors are created
 * by an administrator after a phone call and never sign in; when it is set, the
 * account is the vendor's own identity inside this tenant (edgeCases Q24).
 *
 * Soft delete (R3): retiring a vendor must not erase the quotes it submitted.
 * The name and the linked account are unique among *live* rows only, so "ACME
 * (2019)" can be retired and a fresh "ACME" hired without rewriting history.
 */
export const vendors = pgTable(
  'vendors',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** The person at the firm the operations team talks to. */
    contactName: text('contact_name'),
    /**
     * The firm's address, not a resident's. Stored lowercase so the portal link
     * and a later invitation match the same row.
     */
    email: text('email'),
    phone: text('phone'),
    notes: text('notes'),
    /** The portal account, when the firm signs in. One live vendor per account. */
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    /** A retired vendor keeps its history but cannot be assigned new work. */
    isActive: boolean('is_active').notNull().default(true),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('vendors_name_not_blank', sql`length(btrim(${table.name})) between 1 and 120`),
    check(
      'vendors_email_shape',
      sql`${table.email} is null or (${table.email} = lower(${table.email}) and position('@' in ${table.email}) > 1 and length(${table.email}) between 3 and 254)`,
    ),
    check(
      'vendors_phone_shape',
      sql`${table.phone} is null or (length(btrim(${table.phone})) between 3 and 40)`,
    ),
    // Parent side of the composite FKs used by assignments and quotes, so a
    // tenant A row can never point at a tenant B vendor (R6).
    unique('vendors_tenant_id_unique').on(table.tenantId, table.id),
    uniqueIndex('vendors_tenant_name_unique')
      .on(table.tenantId, table.name)
      .where(sql`deleted_at is null`),
    uniqueIndex('vendors_tenant_user_unique')
      .on(table.tenantId, table.userId)
      .where(sql`user_id is not null and deleted_at is null`),
    index('vendors_tenant_active_idx').on(table.tenantId, table.isActive, table.name),
  ],
);

/**
 * Which vendor is doing a work order (P10-T4).
 *
 * Deliberately a table of its own rather than a nullable `member_id` on
 * `work_order_assignments`. The technician assignment is a *person* holding a
 * checklist, a cap, and a response clock; the vendor engagement is a firm with a
 * quote attached. Making `member_id` nullable would have weakened every consumer
 * of that table (reminders, exports, recipient selection) to satisfy one new
 * party — and a work order is either done by a team of people or handed to one
 * firm, which the partial unique indexes below state.
 *
 * Unassigning sets `unassigned_at` instead of deleting, for the same reason the
 * member assignment does: the history of who held the job is part of the job.
 */
export const workOrderVendorAssignments = pgTable(
  'work_order_vendor_assignments',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    workOrderId: uuid('work_order_id').notNull(),
    vendorId: uuid('vendor_id').notNull(),
    assignedByMemberId: uuid('assigned_by_member_id'),
    assignedAt: timestamp('assigned_at', { withTimezone: true }).notNull().defaultNow(),
    unassignedAt: timestamp('unassigned_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'work_order_vendor_assignments_tenant_order_fk',
      columns: [table.tenantId, table.workOrderId],
      foreignColumns: [workOrders.tenantId, workOrders.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'work_order_vendor_assignments_tenant_vendor_fk',
      columns: [table.tenantId, table.vendorId],
      foreignColumns: [vendors.tenantId, vendors.id],
    }),
    foreignKey({
      name: 'work_order_vendor_assignments_tenant_actor_fk',
      columns: [table.tenantId, table.assignedByMemberId],
      foreignColumns: [organizationMembers.tenantId, organizationMembers.id],
    }),
    // One live firm per job: a second assignment means the first was ended.
    uniqueIndex('work_order_vendor_assignments_live_order_unique')
      .on(table.tenantId, table.workOrderId)
      .where(sql`unassigned_at is null`),
    index('work_order_vendor_assignments_tenant_vendor_idx').on(
      table.tenantId,
      table.vendorId,
      table.workOrderId,
    ),
  ],
);

/**
 * A price a vendor offers for a work order (P10-T4; edgeCases Q89).
 *
 * The flow is `draft → submitted → approved | rejected`. A decision needs
 * `quote.approve`, which is deliberately not a work-order capability: the person
 * who can start and finish a job is not necessarily the person who may commit
 * the tenant's money.
 *
 * `amount` is `numeric(12,2)` and reaches the API as a **decimal string** — money
 * in a JavaScript number is 0.1 + 0.2 = 0.30000000000000004, and this column is
 * read back into an invoice in P11. `currency` is fixed to `'EGP'` for now and
 * carried explicitly anyway: the day a second currency appears, the row already
 * says which one it meant (edgeCases Q91).
 *
 * The timestamps are part of the state, enforced by CHECK: a row that claims
 * `submitted` without a submission time, or `approved` without a decided-by, is
 * a row nobody can audit.
 */
export const vendorQuotes = pgTable(
  'vendor_quotes',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    workOrderId: uuid('work_order_id').notNull(),
    vendorId: uuid('vendor_id').notNull(),
    amount: numeric('amount', { precision: 12, scale: 2 }).notNull(),
    currency: text('currency').notNull().default('EGP'),
    status: text('status').notNull().default('draft'),
    note: text('note'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decidedByMemberId: uuid('decided_by_member_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'vendor_quotes_tenant_order_fk',
      columns: [table.tenantId, table.workOrderId],
      foreignColumns: [workOrders.tenantId, workOrders.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'vendor_quotes_tenant_vendor_fk',
      columns: [table.tenantId, table.vendorId],
      foreignColumns: [vendors.tenantId, vendors.id],
    }),
    foreignKey({
      name: 'vendor_quotes_tenant_decider_fk',
      columns: [table.tenantId, table.decidedByMemberId],
      foreignColumns: [organizationMembers.tenantId, organizationMembers.id],
    }),
    check(
      'vendor_quotes_status_check',
      sql`${table.status} in ('draft', 'submitted', 'approved', 'rejected')`,
    ),
    check(
      'vendor_quotes_amount_range',
      sql`${table.amount} >= 0 and ${table.amount} < 10000000000`,
    ),
    check('vendor_quotes_currency_egp', sql`${table.currency} = 'EGP'`),
    check('vendor_quotes_note_length', sql`${table.note} is null or length(${table.note}) <= 1000`),
    // The state and its timestamps cannot disagree.
    check(
      'vendor_quotes_submission_matches_status',
      sql`(${table.status} = 'draft') = (${table.submittedAt} is null)`,
    ),
    check(
      'vendor_quotes_decision_matches_status',
      sql`((${table.status} in ('approved', 'rejected')) = (${table.decidedAt} is not null and ${table.decidedByMemberId} is not null))`,
    ),
    // One live offer per vendor per job: a revision replaces the previous draft,
    // and a rejected quote can be re-quoted.
    uniqueIndex('vendor_quotes_live_offer_unique')
      .on(table.tenantId, table.workOrderId, table.vendorId)
      .where(sql`status in ('draft', 'submitted')`),
    index('vendor_quotes_tenant_order_idx').on(table.tenantId, table.workOrderId, table.createdAt),
    index('vendor_quotes_tenant_status_idx').on(table.tenantId, table.status, table.createdAt),
  ],
);

export type Vendor = typeof vendors.$inferSelect;
export type NewVendor = typeof vendors.$inferInsert;
export type WorkOrderVendorAssignment = typeof workOrderVendorAssignments.$inferSelect;
export type VendorQuote = typeof vendorQuotes.$inferSelect;
export type NewVendorQuote = typeof vendorQuotes.$inferInsert;
