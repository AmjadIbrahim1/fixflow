import { sql } from 'drizzle-orm';
import {
  boolean,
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

import { maintenanceCategories } from './categories.js';
import { organizations } from './organizations.js';
import { maintenanceRequests } from './requests.js';

/**
 * A versioned SLA policy (P7-T1).
 *
 * **A policy row is immutable once superseded.** Editing a policy does not update
 * it — it inserts a new row with `version + 1` and `created_from_id` pointing at
 * the row it replaces, then deactivates the old one (edgeCases Q58). That is why
 * there is no `updated_at` here: a row that can be edited is a row whose running
 * instances no longer mean what they said when they started. An instance pins the
 * version it began with, and the numbers behind a past breach stay readable
 * forever.
 *
 * `category_id` is the policy's scope: null is the organization default, a
 * category narrows it (P7-T3 resolves category first, then falls back). The
 * partial unique index allows exactly one *active* policy per scope — two active
 * policies for one category would make the outcome depend on row order, which is
 * not a business rule anybody could explain.
 *
 * **`pause_statuses` rather than `pause_on_hold`.** The floor-plan note and
 * edge Q56 both describe "pause while waiting for parts"; a boolean plus an array
 * would be the same fact stored twice, and the second copy is the one that goes
 * stale. One array holds the whole rule, and the settings UI's checkbox is
 * `includes('waiting_parts')`. The CHECK restricts membership to statuses the
 * workflow actually has, so a typo cannot silently disable pausing.
 *
 * `critical_multiplier` / `high_multiplier` scale the targets down by priority
 * (P7-T2). Medium and low are the unmultiplied baseline — storing a `1.00` column
 * for them would invite someone to "configure" the baseline and get a policy that
 * means nothing.
 */
export const slaPolicies = pgTable(
  'sla_policies',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    /** Groups a version chain; unique per tenant per version number. */
    name: text('name').notNull(),
    /** 1 for the first policy in a chain, +1 for every edit. */
    version: integer('version').notNull().default(1),
    isActive: boolean('is_active').notNull().default(true),
    /** The row this version replaced; null for the first of a chain. */
    createdFromId: uuid('created_from_id'),
    /** Null = organization default; set = this category only. */
    categoryId: uuid('category_id'),
    responseMinutes: integer('response_minutes').notNull(),
    resolutionMinutes: integer('resolution_minutes').notNull(),
    /** Statuses during which the clock stops (edge Q56). */
    pauseStatuses: text('pause_statuses')
      .array()
      .notNull()
      .default(sql`'{waiting_parts}'::text[]`),
    criticalMultiplier: numeric('critical_multiplier', { precision: 4, scale: 2 })
      .notNull()
      .default('0.50'),
    highMultiplier: numeric('high_multiplier', { precision: 4, scale: 2 })
      .notNull()
      .default('0.75'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'sla_policies_tenant_category_fk',
      columns: [table.tenantId, table.categoryId],
      foreignColumns: [maintenanceCategories.tenantId, maintenanceCategories.id],
    }),
    // A version chain cannot cross tenants, and cannot point at itself.
    foreignKey({
      name: 'sla_policies_tenant_created_from_fk',
      columns: [table.tenantId, table.createdFromId],
      foreignColumns: [table.tenantId, table.id],
    }),
    check('sla_policies_name_not_blank', sql`length(btrim(${table.name})) between 1 and 80`),
    check('sla_policies_version_positive', sql`${table.version} >= 1`),
    check('sla_policies_response_positive', sql`${table.responseMinutes} >= 1`),
    check(
      'sla_policies_resolution_not_before_response',
      sql`${table.resolutionMinutes} >= ${table.responseMinutes}`,
    ),
    check(
      'sla_policies_pause_statuses_known',
      sql`${table.pauseStatuses} <@ array['waiting_parts']::text[]`,
    ),
    check(
      'sla_policies_multipliers_in_range',
      sql`${table.criticalMultiplier} > 0 and ${table.criticalMultiplier} <= 1
          and ${table.highMultiplier} > 0 and ${table.highMultiplier} <= 1`,
    ),
    check('sla_policies_not_own_predecessor', sql`${table.id} <> ${table.createdFromId}`),
    unique('sla_policies_tenant_id_unique').on(table.tenantId, table.id),
    unique('sla_policies_tenant_name_version_unique').on(table.tenantId, table.name, table.version),
    /**
     * Exactly one active policy per scope, written as two partial indexes rather
     * than one index relying on NULLs comparing equal.
     *
     * `category_id` is null for the organization default, and in SQL every null is
     * distinct — so a single `unique(tenant_id, category_id) where is_active`
     * would happily accept a second default policy. Splitting the rule into
     * "category-scoped rows" and "the default row" states the requirement in the
     * form the database can actually enforce, and each index name says which half
     * it is.
     */
    uniqueIndex('sla_policies_active_category_unique')
      .on(table.tenantId, table.categoryId)
      .where(sql`${table.isActive} and ${table.categoryId} is not null`),
    uniqueIndex('sla_policies_active_default_unique')
      .on(table.tenantId)
      .where(sql`${table.isActive} and ${table.categoryId} is null`),
    index('sla_policies_tenant_active_idx').on(table.tenantId, table.isActive),
  ],
);

/**
 * One request's clock against one policy version (P7-T1).
 *
 * Created when the request is created and never recomputed from later edits
 * (edge Q45): a manager changing the category an hour later does not get to
 * rewrite history, and moving the goalposts would make every past breach
 * unexplainable.
 *
 * The multipliers and the policy version are **snapshotted**, not joined at read
 * time. A reopen starts a fresh resolution clock (Q64) and must use the same
 * numbers the request started under, even if the policy has been edited since —
 * which a join through `policy_id` could not guarantee if the chain were ever
 * rebuilt.
 *
 * `paused_at` is the missing half of `paused_total_seconds`: you can only
 * accumulate paused time if you know when the current pause began. It is null
 * while the clock runs, which also makes "is it paused right now?" a column read
 * rather than a comparison against a list of statuses that may have changed.
 *
 * `next_check_at` is when the scanner should next look at this instance — the
 * deadline itself while running, the deadline plus the paused time while paused.
 * Without it the scan is a full table read every minute.
 */
export const slaInstances = pgTable(
  'sla_instances',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    /** One clock per request; reopening resets it rather than stacking a second. */
    requestId: uuid('request_id').notNull(),
    policyId: uuid('policy_id').notNull(),
    /** The version pinned at creation, readable without a join (edge Q58). */
    policyVersion: integer('policy_version').notNull(),
    /** Snapshot of the multiplier applied to this request's priority. */
    priorityMultiplier: numeric('priority_multiplier', { precision: 4, scale: 2 })
      .notNull()
      .default('1.00'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    responseDueAt: timestamp('response_due_at', { withTimezone: true }).notNull(),
    /** Set by the first move to In Progress — assignment alone is not a response. */
    responseMetAt: timestamp('response_met_at', { withTimezone: true }),
    resolutionDueAt: timestamp('resolution_due_at', { withTimezone: true }).notNull(),
    /** Set when the work is resolved; freezes the resolution target. */
    completedAt: timestamp('completed_at', { withTimezone: true }),
    pausedTotalSeconds: integer('paused_total_seconds').notNull().default(0),
    /** Start of the current pause; null while the clock is running. */
    pausedAt: timestamp('paused_at', { withTimezone: true }),
    /** Set once, by the scanner, when a target is missed (P7-T4). */
    breachedAt: timestamp('breached_at', { withTimezone: true }),
    escalationLevel: integer('escalation_level').notNull().default(0),
    /** How many times this request has been reopened; each resets the clock. */
    reopenCount: integer('reopen_count').notNull().default(0),
    /** When the scanner should next evaluate this instance. */
    nextCheckAt: timestamp('next_check_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'sla_instances_tenant_request_fk',
      columns: [table.tenantId, table.requestId],
      foreignColumns: [maintenanceRequests.tenantId, maintenanceRequests.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'sla_instances_tenant_policy_fk',
      columns: [table.tenantId, table.policyId],
      foreignColumns: [slaPolicies.tenantId, slaPolicies.id],
    }),
    check('sla_instances_policy_version_positive', sql`${table.policyVersion} >= 1`),
    check('sla_instances_paused_non_negative', sql`${table.pausedTotalSeconds} >= 0`),
    check('sla_instances_escalation_non_negative', sql`${table.escalationLevel} >= 0`),
    check('sla_instances_reopen_non_negative', sql`${table.reopenCount} >= 0`),
    check('sla_instances_targets_ordered', sql`${table.resolutionDueAt} >= ${table.responseDueAt}`),
    unique('sla_instances_tenant_id_unique').on(table.tenantId, table.id),
    unique('sla_instances_tenant_request_unique').on(table.tenantId, table.requestId),
    /**
     * The scanner's query: open instances whose next check has come due. Partial,
     * because a completed instance is never scanned again and would otherwise sit
     * in the index forever.
     */
    index('sla_instances_open_due_idx')
      .on(table.tenantId, table.nextCheckAt)
      .where(sql`${table.completedAt} is null`),
    index('sla_instances_tenant_due_idx').on(table.tenantId, table.resolutionDueAt),
  ],
);

/**
 * One escalation per (instance, level) — the dedupe the scanner relies on (P7-T4).
 *
 * A unique row is what makes a retried job safe: the worker inserts, `on conflict
 * do nothing` returns no row, and "somebody was already told" is a fact the
 * database can prove rather than a counter the code hopes it incremented once.
 * `notified_at` is separate from `created_at` so a failed send is visibly
 * different from a sent one.
 */
export const slaEscalations = pgTable(
  'sla_escalations',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    instanceId: uuid('instance_id').notNull(),
    /** 1 = response missed, 2 = resolution missed, 3+ = repeat breach. */
    level: integer('level').notNull(),
    reason: text('reason').notNull(),
    notifiedAt: timestamp('notified_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'sla_escalations_tenant_instance_fk',
      columns: [table.tenantId, table.instanceId],
      foreignColumns: [slaInstances.tenantId, slaInstances.id],
    }).onDelete('cascade'),
    check('sla_escalations_level_positive', sql`${table.level} >= 1`),
    check(
      'sla_escalations_reason_known',
      sql`${table.reason} in ('response_missed', 'resolution_missed', 'repeat_breach')`,
    ),
    unique('sla_escalations_tenant_instance_level_unique').on(
      table.tenantId,
      table.instanceId,
      table.level,
    ),
    index('sla_escalations_tenant_instance_idx').on(table.tenantId, table.instanceId),
  ],
);

export type SlaPolicy = typeof slaPolicies.$inferSelect;
export type NewSlaPolicy = typeof slaPolicies.$inferInsert;
export type SlaInstance = typeof slaInstances.$inferSelect;
export type NewSlaInstance = typeof slaInstances.$inferInsert;
export type SlaEscalation = typeof slaEscalations.$inferSelect;
