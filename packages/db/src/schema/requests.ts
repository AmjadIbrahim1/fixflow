import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import { assets } from './assets.js';
import { maintenanceCategories } from './categories.js';
import { organizationMembers } from './memberships.js';
import { organizations } from './organizations.js';
import { properties, units } from './properties.js';

/**
 * A per-tenant counter for the human-facing request code (`REQ-000123`).
 *
 * Why a table and not `max(code) + 1`: two requests created in the same
 * millisecond would read the same maximum and one of them would fail the unique
 * index — or, worse, be retried into a gap. Why not a sequence: sequences are
 * database-global, and each tenant needs its own series starting at 1.
 *
 * `last_value` only ever moves forward, so a deleted request never frees its
 * number: a code that appears in an email, a printed work order, or a phone call
 * must never be reused (P5-T2).
 */
export const requestCounters = pgTable(
  'request_counters',
  {
    tenantId: uuid('tenant_id')
      .primaryKey()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    lastValue: bigint('last_value', { mode: 'number' }).notNull().default(0),
  },
  (table) => [check('request_counters_last_value_non_negative', sql`${table.lastValue} >= 0`)],
);

/**
 * A maintenance request: the thing a resident reports and the organization works.
 *
 * Two choices are worth reading before the columns:
 *
 *  1. **`requester_member_id` points at the membership, not the user.** The
 *     requester belongs to *this* tenant; the composite foreign key makes that a
 *     database fact rather than a promise, and a removed member stays resolvable
 *     because membership rows are suspended, never deleted (R22).
 *  2. **`building_id_snapshot` records where the unit was when the request was
 *     filed.** Units can move between buildings (edgeCases E32); a report must
 *     show the location as it was, which a join through today's `units` row cannot
 *     do. It is deliberately not a foreign key: it is history, not a reference.
 *
 * `status` is text with a CHECK rather than a PostgreSQL enum: adding a value to
 * an enum is a migration that cannot run inside a transaction on older versions,
 * and the lifecycle is already a single table in `@fixflow/shared`.
 */
export const maintenanceRequests = pgTable(
  'maintenance_requests',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    /** Human-facing, sequential per tenant, never reused: `REQ-000123`. */
    code: text('code').notNull(),
    propertyId: uuid('property_id').notNull(),
    /** The building the unit was in when the request was filed. History only. */
    buildingIdSnapshot: uuid('building_id_snapshot'),
    unitId: uuid('unit_id'),
    categoryId: uuid('category_id'),
    assetId: uuid('asset_id'),
    requesterMemberId: uuid('requester_member_id').notNull(),
    title: text('title').notNull(),
    description: text('description').notNull(),
    /**
     * Normalized text for Arabic-aware search (P9-T5).
     *
     * Stored rather than computed in the query so the trigram index can index it:
     * `normalize_arabic()` folds hamza/alef forms, alef maqsura to ya, ta marbuta
     * to ha, strips diacritics and tatweel, and converts Arabic-Indic digits to
     * Latin, so «أحمد» and «احمد» produce the same string. The function is created
     * by `sql/search.sql` (bootstrap, before any migration can reference it).
     *
     * `code` is included because the human-facing `REQ-000123` is searchable; the
     * unit label lives in another table and is matched through the join in the
     * list query.
     */
    searchText: text('search_text').generatedAlwaysAs(
      sql`normalize_arabic(coalesce("title", '') || ' ' || coalesce("description", '') || ' ' || coalesce("code", ''))`,
    ),
    status: text('status').notNull().default('pending'),
    priority: text('priority').notNull().default('medium'),
    /** `web` = raised by the requester themselves; `staff` = on their behalf. */
    source: text('source').notNull().default('web'),
    isEmergency: boolean('is_emergency').notNull().default(false),
    /** Optimistic locking for concurrent edits (edgeCases E49). */
    version: integer('version').notNull().default(1),
    reopenCount: integer('reopen_count').notNull().default(0),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    cancelledReason: text('cancelled_reason'),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'maintenance_requests_tenant_property_fk',
      columns: [table.tenantId, table.propertyId],
      foreignColumns: [properties.tenantId, properties.id],
    }),
    foreignKey({
      name: 'maintenance_requests_tenant_unit_fk',
      columns: [table.tenantId, table.unitId],
      foreignColumns: [units.tenantId, units.id],
    }),
    foreignKey({
      name: 'maintenance_requests_tenant_category_fk',
      columns: [table.tenantId, table.categoryId],
      foreignColumns: [maintenanceCategories.tenantId, maintenanceCategories.id],
    }),
    foreignKey({
      name: 'maintenance_requests_tenant_asset_fk',
      columns: [table.tenantId, table.assetId],
      foreignColumns: [assets.tenantId, assets.id],
    }),
    foreignKey({
      name: 'maintenance_requests_tenant_requester_fk',
      columns: [table.tenantId, table.requesterMemberId],
      foreignColumns: [organizationMembers.tenantId, organizationMembers.id],
    }),
    check(
      'maintenance_requests_status_check',
      sql`${table.status} in ('pending', 'assigned', 'in_progress', 'waiting_parts', 'resolved', 'closed', 'rejected', 'cancelled')`,
    ),
    check(
      'maintenance_requests_priority_check',
      sql`${table.priority} in ('low', 'medium', 'high', 'critical')`,
    ),
    check('maintenance_requests_source_check', sql`${table.source} in ('web', 'staff')`),
    check(
      'maintenance_requests_title_not_blank',
      sql`length(btrim(${table.title})) between 1 and 140`,
    ),
    check(
      'maintenance_requests_description_not_blank',
      sql`length(btrim(${table.description})) between 1 and 4000`,
    ),
    check('maintenance_requests_version_positive', sql`${table.version} >= 1`),
    check('maintenance_requests_reopen_count_non_negative', sql`${table.reopenCount} >= 0`),
    // A cancelled request without a reason is a request nobody can explain later.
    check(
      'maintenance_requests_cancelled_needs_reason',
      sql`${table.status} <> 'cancelled' or length(btrim(coalesce(${table.cancelledReason}, ''))) > 0`,
    ),
    check(
      'maintenance_requests_closed_needs_timestamp',
      sql`${table.status} <> 'closed' or ${table.closedAt} is not null`,
    ),
    unique('maintenance_requests_tenant_code_unique').on(table.tenantId, table.code),
    unique('maintenance_requests_tenant_id_unique').on(table.tenantId, table.id),
    index('maintenance_requests_tenant_status_created_idx').on(
      table.tenantId,
      table.status,
      table.createdAt,
    ),
    index('maintenance_requests_tenant_priority_created_idx').on(
      table.tenantId,
      table.priority,
      table.createdAt,
    ),
    index('maintenance_requests_tenant_unit_created_idx').on(
      table.tenantId,
      table.unitId,
      table.createdAt,
    ),
    index('maintenance_requests_tenant_requester_idx').on(table.tenantId, table.requesterMemberId),
    /**
     * The asset history (P4-T3's `GET /assets/:id`) reads the newest requests for
     * one asset. Without this the query is a sequential scan of the tenant's whole
     * request table every time someone opens an asset.
     */
    index('maintenance_requests_tenant_asset_created_idx').on(
      table.tenantId,
      table.assetId,
      table.createdAt,
    ),
    /**
     * Trigram index for the normalized column (P9-T5). `gin_trgm_ops` makes
     * `ILIKE '%term%'` indexable; without it Arabic search is a sequential scan
     * of every request in the tenant.
     */
    index('maintenance_requests_search_trgm_idx').using('gin', sql`"search_text" gin_trgm_ops`),
  ],
);

/**
 * The user-facing timeline (floor plan §20.11): what happened to this request,
 * in the order a person would tell it.
 *
 * Not an audit log. An audit log records who did what for security review and is
 * append-only; this is the story the requester is allowed to read. They share a
 * shape but not a purpose, which is why this table has no `internal` events — a
 * comment with internal visibility is filtered by `request_comments`, not hidden
 * here after the fact.
 */
export const activityEvents = pgTable(
  'activity_events',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    requestId: uuid('request_id').notNull(),
    /** `created`, `status_changed`, `priority_changed`, `comment`, … */
    type: text('type').notNull(),
    /** Null for events the system produced (SLA breach, auto-close). */
    actorMemberId: uuid('actor_member_id'),
    /** Before/after values, ids, and the reason when one was required. */
    data: jsonb('data')
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'activity_events_tenant_request_fk',
      columns: [table.tenantId, table.requestId],
      foreignColumns: [maintenanceRequests.tenantId, maintenanceRequests.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'activity_events_tenant_actor_fk',
      columns: [table.tenantId, table.actorMemberId],
      foreignColumns: [organizationMembers.tenantId, organizationMembers.id],
    }),
    index('activity_events_tenant_request_created_idx').on(
      table.tenantId,
      table.requestId,
      table.createdAt,
    ),
  ],
);

/**
 * A comment on a request: `public` is visible to the requester, `internal` is
 * staff-only (edgeCases Q24).
 *
 * The visibility is stored rather than implied by the author's role: the same
 * manager writes both kinds, and a rule like "managers' comments are internal"
 * would make every comment on a request invisible to the person who filed it.
 */
export const requestComments = pgTable(
  'request_comments',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    requestId: uuid('request_id').notNull(),
    authorMemberId: uuid('author_member_id').notNull(),
    body: text('body').notNull(),
    visibility: text('visibility').notNull().default('public'),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'request_comments_tenant_request_fk',
      columns: [table.tenantId, table.requestId],
      foreignColumns: [maintenanceRequests.tenantId, maintenanceRequests.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'request_comments_tenant_author_fk',
      columns: [table.tenantId, table.authorMemberId],
      foreignColumns: [organizationMembers.tenantId, organizationMembers.id],
    }),
    check('request_comments_visibility_check', sql`${table.visibility} in ('public', 'internal')`),
    check('request_comments_body_not_blank', sql`length(btrim(${table.body})) between 1 and 4000`),
    index('request_comments_tenant_request_created_idx').on(
      table.tenantId,
      table.requestId,
      table.createdAt,
    ),
  ],
);

/**
 * An uploaded image, and its journey from "presigned" to "attached" (P5-T4).
 *
 * `request_id` is nullable **on purpose**: the upload is authorised and written
 * before the browser has sent the bytes, so the row has to exist first
 * (`status = 'pending'`). A periodic job deletes pending rows older than 24 hours
 * (edgeCases Q67) — which is why the index is on `(tenant, status, created_at)`
 * and not on the request.
 *
 * Metadata lives here; the bytes live in object storage. Nothing in this table is
 * a URL: a URL that is stored is a URL somebody will leak.
 */
export const requestAttachments = pgTable(
  'request_attachments',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    requestId: uuid('request_id'),
    uploadedByMemberId: uuid('uploaded_by_member_id').notNull(),
    /** Key in the storage driver; never exposed to a client directly. */
    storageKey: text('storage_key').notNull(),
    originalName: text('original_name').notNull(),
    contentType: text('content_type').notNull(),
    byteSize: integer('byte_size').notNull(),
    status: text('status').notNull().default('pending'),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'request_attachments_tenant_request_fk',
      columns: [table.tenantId, table.requestId],
      foreignColumns: [maintenanceRequests.tenantId, maintenanceRequests.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'request_attachments_tenant_uploader_fk',
      columns: [table.tenantId, table.uploadedByMemberId],
      foreignColumns: [organizationMembers.tenantId, organizationMembers.id],
    }),
    check('request_attachments_status_check', sql`${table.status} in ('pending', 'attached')`),
    check('request_attachments_byte_size_positive', sql`${table.byteSize} > 0`),
    // An attached row must name its request; a pending one must not, or the
    // cleanup job would delete an image that is already on a request.
    check(
      'request_attachments_status_matches_request',
      sql`(${table.status} = 'attached') = (${table.requestId} is not null)`,
    ),
    index('request_attachments_tenant_status_created_idx').on(
      table.tenantId,
      table.status,
      table.createdAt,
    ),
    index('request_attachments_tenant_request_idx').on(table.tenantId, table.requestId),
  ],
);

/**
 * "These two requests are the same problem" (edgeCases Q38).
 *
 * A link, not a merge: neighbours who report the same burst pipe keep their own
 * threads, their own requester, and their own closure.
 */
export const relatedRequests = pgTable(
  'related_requests',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    requestId: uuid('request_id').notNull(),
    relatedRequestId: uuid('related_request_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      name: 'related_requests_pkey',
      columns: [table.requestId, table.relatedRequestId],
    }),
    foreignKey({
      name: 'related_requests_tenant_request_fk',
      columns: [table.tenantId, table.requestId],
      foreignColumns: [maintenanceRequests.tenantId, maintenanceRequests.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'related_requests_tenant_related_fk',
      columns: [table.tenantId, table.relatedRequestId],
      foreignColumns: [maintenanceRequests.tenantId, maintenanceRequests.id],
    }).onDelete('cascade'),
    check('related_requests_not_self', sql`${table.requestId} <> ${table.relatedRequestId}`),
    index('related_requests_tenant_related_idx').on(table.tenantId, table.relatedRequestId),
  ],
);

export type RequestCounter = typeof requestCounters.$inferSelect;
export type MaintenanceRequest = typeof maintenanceRequests.$inferSelect;
export type NewMaintenanceRequest = typeof maintenanceRequests.$inferInsert;
export type ActivityEvent = typeof activityEvents.$inferSelect;
export type RequestComment = typeof requestComments.$inferSelect;
export type RequestAttachment = typeof requestAttachments.$inferSelect;
export type RelatedRequest = typeof relatedRequests.$inferSelect;
