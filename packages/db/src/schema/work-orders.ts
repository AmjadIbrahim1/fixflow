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
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { organizationMembers } from './memberships.js';
import { organizations } from './organizations.js';
import { maintenanceRequests } from './requests.js';

/**
 * A piece of work on a request (P6-T1).
 *
 * A request can need several — "replace the valve" and "repaint the ceiling" are one
 * report and two jobs — and each one is assigned, scheduled, and completed on its
 * own. The request's own status is then *derived* from these
 * (`aggregateRequestStatus`, P6-T2), which is why nothing here writes to the parent.
 *
 * `version` is optimistic locking for concurrent edits (edgeCases E49): two managers
 * rescheduling the same job must not silently overwrite each other, and the loser
 * gets `409 STALE_VERSION` with the current version so it can retry knowingly.
 *
 * `completed_at` is required when the status says completed — a completed job with
 * no completion time cannot appear honestly in a report.
 */
export const workOrders = pgTable(
  'work_orders',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    requestId: uuid('request_id').notNull(),
    title: text('title').notNull(),
    status: text('status').notNull().default('assigned'),
    scheduledAt: timestamp('scheduled_at', { withTimezone: true }),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    version: integer('version').notNull().default(1),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'work_orders_tenant_request_fk',
      columns: [table.tenantId, table.requestId],
      foreignColumns: [maintenanceRequests.tenantId, maintenanceRequests.id],
    }).onDelete('cascade'),
    check(
      'work_orders_status_check',
      sql`${table.status} in ('assigned', 'in_progress', 'waiting_parts', 'completed', 'cancelled')`,
    ),
    check('work_orders_title_not_blank', sql`length(btrim(${table.title})) between 1 and 140`),
    check('work_orders_version_positive', sql`${table.version} >= 1`),
    check(
      'work_orders_completed_needs_timestamp',
      sql`${table.status} <> 'completed' or ${table.completedAt} is not null`,
    ),
    unique('work_orders_tenant_id_unique').on(table.tenantId, table.id),
    index('work_orders_tenant_status_scheduled_idx').on(
      table.tenantId,
      table.status,
      table.scheduledAt,
    ),
    index('work_orders_tenant_request_idx').on(table.tenantId, table.requestId),
  ],
);

/**
 * Who is doing a work order (R5).
 *
 * A "team" is not an entity in this product: it is two or more assignment rows with a
 * `role`, one of them the `lead`. That keeps "who is answerable for this job?" a
 * column instead of a join table nobody joins, and it lets one person lead two jobs
 * without a team object to keep tidy.
 *
 * The partial unique index means a member can hold at most one *live* assignment on
 * an order — unassigning sets `unassigned_at`, so re-assigning the same person later
 * is a new row and the history of both stays intact.
 */
export const workOrderAssignments = pgTable(
  'work_order_assignments',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    workOrderId: uuid('work_order_id').notNull(),
    memberId: uuid('member_id').notNull(),
    role: text('role').notNull().default('lead'),
    assignedAt: timestamp('assigned_at', { withTimezone: true }).notNull().defaultNow(),
    respondedAt: timestamp('responded_at', { withTimezone: true }),
    unassignedAt: timestamp('unassigned_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'work_order_assignments_tenant_order_fk',
      columns: [table.tenantId, table.workOrderId],
      foreignColumns: [workOrders.tenantId, workOrders.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'work_order_assignments_tenant_member_fk',
      columns: [table.tenantId, table.memberId],
      foreignColumns: [organizationMembers.tenantId, organizationMembers.id],
    }),
    check('work_order_assignments_role_check', sql`${table.role} in ('lead', 'helper')`),
    uniqueIndex('work_order_assignments_live_member_unique')
      .on(table.tenantId, table.workOrderId, table.memberId)
      .where(sql`unassigned_at is null`),
    index('work_order_assignments_tenant_assignee_order_idx').on(
      table.tenantId,
      table.memberId,
      table.workOrderId,
    ),
  ],
);

/** A checklist line on a work order. Position is unique per order so the list is total. */
export const workOrderTasks = pgTable(
  'work_order_tasks',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    workOrderId: uuid('work_order_id').notNull(),
    position: integer('position').notNull(),
    label: text('label').notNull(),
    done: boolean('done').notNull().default(false),
    doneByMemberId: uuid('done_by_member_id'),
    doneAt: timestamp('done_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'work_order_tasks_tenant_order_fk',
      columns: [table.tenantId, table.workOrderId],
      foreignColumns: [workOrders.tenantId, workOrders.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'work_order_tasks_tenant_done_by_fk',
      columns: [table.tenantId, table.doneByMemberId],
      foreignColumns: [organizationMembers.tenantId, organizationMembers.id],
    }),
    check('work_order_tasks_label_not_blank', sql`length(btrim(${table.label})) between 1 and 200`),
    check('work_order_tasks_position_non_negative', sql`${table.position} >= 0`),
    // A task marked done must say who and when: it is evidence, not a checkbox.
    check(
      'work_order_tasks_done_needs_actor',
      sql`${table.done} = false or (${table.doneByMemberId} is not null and ${table.doneAt} is not null)`,
    ),
    unique('work_order_tasks_tenant_order_position_unique').on(
      table.tenantId,
      table.workOrderId,
      table.position,
    ),
  ],
);

/**
 * Time and notes recorded against a work order.
 *
 * `minutes` is capped at a day: an entry claiming 40 hours is a typo, and letting it
 * through would corrupt every workload report that sums this column.
 */
export const workLogs = pgTable(
  'work_logs',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    workOrderId: uuid('work_order_id').notNull(),
    authorMemberId: uuid('author_member_id').notNull(),
    minutes: integer('minutes').notNull(),
    note: text('note'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'work_logs_tenant_order_fk',
      columns: [table.tenantId, table.workOrderId],
      foreignColumns: [workOrders.tenantId, workOrders.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'work_logs_tenant_author_fk',
      columns: [table.tenantId, table.authorMemberId],
      foreignColumns: [organizationMembers.tenantId, organizationMembers.id],
    }),
    check('work_logs_minutes_range', sql`${table.minutes} between 1 and 1440`),
    index('work_logs_tenant_order_created_idx').on(
      table.tenantId,
      table.workOrderId,
      table.createdAt,
    ),
  ],
);

export type WorkOrder = typeof workOrders.$inferSelect;
export type NewWorkOrder = typeof workOrders.$inferInsert;
export type WorkOrderAssignment = typeof workOrderAssignments.$inferSelect;
export type WorkOrderTask = typeof workOrderTasks.$inferSelect;
export type WorkLog = typeof workLogs.$inferSelect;
