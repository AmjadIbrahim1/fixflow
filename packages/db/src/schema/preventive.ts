import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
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
import { maintenanceRequests } from './requests.js';
import { workOrders } from './work-orders.js';

/**
 * A recurring maintenance schedule (P10-T5).
 *
 * The row answers three questions so the worker does not have to infer them:
 * **what** to generate (title, description, category, place), **how often**
 * (`mode` + `interval_days`), and **when next** (`next_run_at`). Edge Q88 asks for
 * both recurrence types, and the difference between them is visible right here:
 *
 *  - `fixed_interval` anchors on the calendar: the next slot is the previous slot
 *    plus the interval, whatever happened to the work in between.
 *  - `from_completion` anchors on reality: after a run is generated, `next_run_at`
 *    becomes `null` and stays null until the generated request is resolved or
 *    closed; the worker then resumes from the **actual** completion time. A job
 *    that ran long pushes the next one out instead of stacking on top of it.
 *
 * `created_by_member_id` is the requester of every generated request. A preventive
 * job has no resident behind it, and inventing one would put words in somebody's
 * mouth; the person who scheduled the work files it, with `source = 'staff'`.
 *
 * Soft delete (R3): deleting a schedule must not erase the runs it generated, and
 * those runs point at requests whose timeline says where they came from.
 */
export const preventiveSchedules = pgTable(
  'preventive_schedules',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    /** Copied into every generated request, so it is required, not decorative. */
    description: text('description').notNull(),
    propertyId: uuid('property_id').notNull(),
    unitId: uuid('unit_id'),
    assetId: uuid('asset_id'),
    /** The category the generated request is filed under (and its priority). */
    categoryId: uuid('category_id'),
    mode: text('mode').notNull().default('fixed_interval'),
    intervalDays: integer('interval_days').notNull(),
    /**
     * The next slot. `null` means "waiting for the run's request to finish" and is
     * reachable only for `from_completion` — the CHECK below says so.
     */
    nextRunAt: timestamp('next_run_at', { withTimezone: true }),
    lastRunAt: timestamp('last_run_at', { withTimezone: true }),
    isActive: boolean('is_active').notNull().default(true),
    createdByMemberId: uuid('created_by_member_id').notNull(),
    /** Optimistic locking: two planners editing one schedule must not overwrite. */
    version: integer('version').notNull().default(1),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'preventive_schedules_tenant_property_fk',
      columns: [table.tenantId, table.propertyId],
      foreignColumns: [properties.tenantId, properties.id],
    }),
    foreignKey({
      name: 'preventive_schedules_tenant_unit_fk',
      columns: [table.tenantId, table.unitId],
      foreignColumns: [units.tenantId, units.id],
    }),
    foreignKey({
      name: 'preventive_schedules_tenant_asset_fk',
      columns: [table.tenantId, table.assetId],
      foreignColumns: [assets.tenantId, assets.id],
    }),
    foreignKey({
      name: 'preventive_schedules_tenant_category_fk',
      columns: [table.tenantId, table.categoryId],
      foreignColumns: [maintenanceCategories.tenantId, maintenanceCategories.id],
    }),
    foreignKey({
      name: 'preventive_schedules_tenant_author_fk',
      columns: [table.tenantId, table.createdByMemberId],
      foreignColumns: [organizationMembers.tenantId, organizationMembers.id],
    }),
    check(
      'preventive_schedules_title_not_blank',
      sql`length(btrim(${table.title})) between 1 and 140`,
    ),
    check(
      'preventive_schedules_description_not_blank',
      sql`length(btrim(${table.description})) between 1 and 4000`,
    ),
    check(
      'preventive_schedules_mode_check',
      sql`${table.mode} in ('fixed_interval', 'from_completion')`,
    ),
    check('preventive_schedules_interval_range', sql`${table.intervalDays} between 1 and 365`),
    check('preventive_schedules_version_positive', sql`${table.version} >= 1`),
    // A fixed interval always knows its next slot; waiting-for-completion is the
    // only state that may be null, and only for the mode that says so.
    check(
      'preventive_schedules_next_run_matches_mode',
      sql`${table.mode} = 'from_completion' or ${table.nextRunAt} is not null`,
    ),
    unique('preventive_schedules_tenant_id_unique').on(table.tenantId, table.id),
    index('preventive_schedules_due_idx').on(table.tenantId, table.isActive, table.nextRunAt),
  ],
);

/**
 * One generated cycle of a schedule (P10-T5).
 *
 * Its reason to exist is the pair of indexes at the bottom:
 *
 *  - `unique (tenant_id, schedule_id, cycle_due_at)` is **edge Q86 made durable**.
 *    No amount of downtime, retried job, or second worker can generate the same
 *    cycle twice, because the second insert cannot commit.
 *  - `(tenant_id, schedule_id, created_at)` is how the "previous job is still
 *    open" question (edge Q87) is asked: the newest runs first, joined to their
 *    work orders.
 *
 * `cycle_due_at` is the slot that was generated, not the moment the worker got to
 * it: after a five-week outage the schedule lands on the newest missed slot, and
 * the row records *which* slot that was, so the history reads as a schedule
 * rather than as a pile of timestamps around the restart.
 */
export const preventiveRuns = pgTable(
  'preventive_runs',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    scheduleId: uuid('schedule_id').notNull(),
    requestId: uuid('request_id').notNull(),
    workOrderId: uuid('work_order_id').notNull(),
    cycleDueAt: timestamp('cycle_due_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'preventive_runs_tenant_schedule_fk',
      columns: [table.tenantId, table.scheduleId],
      foreignColumns: [preventiveSchedules.tenantId, preventiveSchedules.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'preventive_runs_tenant_request_fk',
      columns: [table.tenantId, table.requestId],
      foreignColumns: [maintenanceRequests.tenantId, maintenanceRequests.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'preventive_runs_tenant_order_fk',
      columns: [table.tenantId, table.workOrderId],
      foreignColumns: [workOrders.tenantId, workOrders.id],
    }).onDelete('cascade'),
    unique('preventive_runs_cycle_unique').on(table.tenantId, table.scheduleId, table.cycleDueAt),
    index('preventive_runs_tenant_schedule_created_idx').on(
      table.tenantId,
      table.scheduleId,
      table.createdAt,
    ),
  ],
);

export type PreventiveSchedule = typeof preventiveSchedules.$inferSelect;
export type NewPreventiveSchedule = typeof preventiveSchedules.$inferInsert;
export type PreventiveRun = typeof preventiveRuns.$inferSelect;
export type NewPreventiveRun = typeof preventiveRuns.$inferInsert;
