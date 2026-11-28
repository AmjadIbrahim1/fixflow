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

import { organizations } from './organizations.js';

/**
 * The maintenance category tree (P5-T1).
 *
 * A category carries the **default priority** a request inherits when the
 * requester picks it (R4): choosing "Gas leak" should not require the resident to
 * also judge severity. The manager can still override it, and the SLA is computed
 * from the final stored priority, never from the suggestion.
 *
 * Depth is capped at **three levels** in the service, not here: a CHECK cannot see
 * its own ancestors without a trigger, and a trigger that walks a tree on every
 * insert is a cost paid on the hot path for a rule that changes rarely. The
 * service owns the rule; the database owns the shape (`parent_id` is a composite
 * FK, so a cross-tenant parent is impossible).
 *
 * `is_disabled` and `deleted_at` are different, and both exist on purpose:
 * `is_disabled` is "stop offering this" — an operational decision that keeps the
 * row and its history intact (edgeCases E44) — while `deleted_at` is "this row was
 * a mistake". Disabling a parent hides its whole subtree from *selection*; nothing
 * about existing records changes, which is why the flag is not copied onto
 * children.
 *
 * No `sla_policy_id` yet: SLA policies arrive in P7, and a uuid column with no
 * referent would be a promise the schema cannot keep.
 */
export const maintenanceCategories = pgTable(
  'maintenance_categories',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    parentId: uuid('parent_id'),
    nameAr: text('name_ar').notNull(),
    nameEn: text('name_en').notNull(),
    defaultPriority: text('default_priority').notNull().default('medium'),
    /** Manual ordering inside a parent; ties fall back to the name. */
    sort: integer('sort').notNull().default(0),
    isDisabled: boolean('is_disabled').notNull().default(false),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Self-reference on the composite key: a child cannot name a parent in
    // another tenant, and `MATCH SIMPLE` means a root row (null parent) skips the
    // check, which is exactly what a root is.
    foreignKey({
      name: 'maintenance_categories_tenant_parent_fk',
      columns: [table.tenantId, table.parentId],
      foreignColumns: [table.tenantId, table.id],
    }),
    check(
      'maintenance_categories_name_ar_not_blank',
      sql`length(btrim(${table.nameAr})) between 1 and 80`,
    ),
    check(
      'maintenance_categories_name_en_not_blank',
      sql`length(btrim(${table.nameEn})) between 1 and 80`,
    ),
    check(
      'maintenance_categories_priority_check',
      sql`${table.defaultPriority} in ('low', 'medium', 'high', 'critical')`,
    ),
    check('maintenance_categories_not_own_parent', sql`${table.id} <> ${table.parentId}`),
    unique('maintenance_categories_tenant_id_unique').on(table.tenantId, table.id),
    index('maintenance_categories_tenant_parent_idx').on(
      table.tenantId,
      table.parentId,
      table.sort,
    ),
  ],
);

export type MaintenanceCategory = typeof maintenanceCategories.$inferSelect;
export type NewMaintenanceCategory = typeof maintenanceCategories.$inferInsert;
