import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { organizations } from './organizations.js';
import { properties, units } from './properties.js';

/**
 * A maintained physical thing: a split unit, a pump, a lift, an extinguisher.
 *
 * An asset belongs to a property and *optionally* to a unit — a generator serves
 * the whole building, while the air conditioner in flat 12 belongs to that unit.
 * `property_id` is therefore always set, and `unit_id` narrows it.
 *
 * Retiring is a status change, not a delete: a retired asset must stay visible on
 * the history of every request that was ever filed against it, while
 * disappearing from the pickers used to open new ones (edgeCases E37). It is
 * also soft-deleted separately (R3) for the case where the row itself was a
 * mistake.
 *
 * Known limitation, stated rather than hidden: nothing at the database level
 * proves that a set `unit_id` belongs to the set `property_id` — that would need
 * `units` to carry a duplicated `property_id`. The service validates it when the
 * asset is written, and P4-T3 tests it.
 */
export const assets = pgTable(
  'assets',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    propertyId: uuid('property_id').notNull(),
    unitId: uuid('unit_id'),
    /** Free-text grouping: HVAC, plumbing, electrical, fire safety… */
    category: text('category').notNull(),
    name: text('name').notNull(),
    /** Manufacturer serial or internal tag; unique per tenant while live. */
    serial: text('serial'),
    installedAt: timestamp('installed_at', { withTimezone: true }),
    status: text('status').notNull().default('active'),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'assets_tenant_property_fk',
      columns: [table.tenantId, table.propertyId],
      foreignColumns: [properties.tenantId, properties.id],
    }).onDelete('cascade'),
    // MATCH SIMPLE (Postgres default): while `unit_id` is null the constraint is
    // not checked, which is exactly the property-level asset case.
    foreignKey({
      name: 'assets_tenant_unit_fk',
      columns: [table.tenantId, table.unitId],
      foreignColumns: [units.tenantId, units.id],
    }),
    check('assets_category_not_blank', sql`length(btrim(${table.category})) between 1 and 60`),
    check('assets_name_not_blank', sql`length(btrim(${table.name})) between 1 and 120`),
    check('assets_status_check', sql`${table.status} in ('active', 'retired')`),
    uniqueIndex('assets_tenant_serial_unique')
      .on(table.tenantId, table.serial)
      .where(sql`serial is not null and deleted_at is null`),
    // Parent side of the composite FKs that reference an asset (a request names
    // one). Without this, `(tenant_id, asset_id)` has no unique target and the
    // migration fails — which is how it was found.
    unique('assets_tenant_id_unique').on(table.tenantId, table.id),
    index('assets_tenant_property_idx').on(table.tenantId, table.propertyId),
    index('assets_tenant_unit_idx').on(table.tenantId, table.unitId),
    index('assets_tenant_status_idx').on(table.tenantId, table.status, table.deletedAt),
  ],
);

export type Asset = typeof assets.$inferSelect;
export type NewAsset = typeof assets.$inferInsert;
