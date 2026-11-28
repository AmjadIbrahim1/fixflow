import { sql } from 'drizzle-orm';
import {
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

import { organizations } from './organizations.js';

/**
 * The physical hierarchy: property → building → unit (understand project Q76).
 *
 * Why every level repeats `tenant_id`: the RLS policy is identical on every
 * tenant-owned table, so a new table cannot be "almost" isolated. Repeating the
 * column is also what makes the composite foreign keys below possible, and those
 * are the only thing that stops a service bug from creating a child row in one
 * tenant pointing at a parent in another (R6, edgeCases E8).
 *
 * Soft delete is on all three (R3): a property that a lease was signed against
 * must remain referenceable by historical requests. The unique indexes are
 * therefore **partial** (`WHERE deleted_at IS NULL`), so a retired code stops
 * reserving its value and a new property can reuse it (edgeCases E36).
 *
 * No `timezone` column, deliberately: the organization already carries the
 * IANA zone that SLA clocks and report boundaries use (R8). A second zone on a
 * property would mean two answers to "what time is it here?" and no rule for
 * which one wins.
 */
export const properties = pgTable(
  'properties',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    /** Human-facing name, e.g. "Nile Tower". */
    name: text('name').notNull(),
    /** Operator code, unique per tenant while live, e.g. "NT-1". */
    code: text('code').notNull(),
    address: text('address'),
    city: text('city'),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('properties_name_not_blank', sql`length(btrim(${table.name})) between 1 and 120`),
    // Same shape as an organization slug: a code ends up in exports and URLs.
    check(
      'properties_code_format',
      sql`${table.code} ~ '^[A-Za-z0-9][A-Za-z0-9_-]*$' and length(${table.code}) between 1 and 32`,
    ),
    uniqueIndex('properties_tenant_code_unique')
      .on(table.tenantId, table.code)
      .where(sql`deleted_at is null`),
    // Parent side of the composite FKs used by buildings, units, and assets.
    unique('properties_tenant_id_unique').on(table.tenantId, table.id),
    index('properties_tenant_deleted_idx').on(table.tenantId, table.deletedAt),
    index('properties_tenant_city_idx').on(table.tenantId, table.city),
  ],
);

/**
 * A block or tower inside a property. Buildings exist so units are not a flat
 * list under a 400-unit compound.
 */
export const buildings = pgTable(
  'buildings',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    propertyId: uuid('property_id').notNull(),
    name: text('name').notNull(),
    /** Optional storey count, used by the unit form as a hint. */
    floors: integer('floors'),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'buildings_tenant_property_fk',
      columns: [table.tenantId, table.propertyId],
      foreignColumns: [properties.tenantId, properties.id],
    }).onDelete('cascade'),
    check('buildings_name_not_blank', sql`length(btrim(${table.name})) between 1 and 120`),
    check(
      'buildings_floors_range',
      sql`${table.floors} is null or ${table.floors} between 0 and 300`,
    ),
    uniqueIndex('buildings_tenant_property_name_unique')
      .on(table.tenantId, table.propertyId, table.name)
      .where(sql`deleted_at is null`),
    unique('buildings_tenant_id_unique').on(table.tenantId, table.id),
    index('buildings_tenant_property_idx').on(table.tenantId, table.propertyId),
  ],
);

/**
 * A lettable unit. It belongs to a building, and moving a unit between buildings
 * is an `update` of `building_id` — the id never changes, so history that
 * references the unit stays valid (edgeCases E32).
 *
 * `status` is stored rather than derived so a list of 2 000 units does not need
 * an aggregate over `unit_members` on every page. The service keeps it in step
 * when the primary member changes; `unit_members` stays the source of truth.
 */
export const units = pgTable(
  'units',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    buildingId: uuid('building_id').notNull(),
    /** Display label inside the building, e.g. "12" or "A-3". */
    label: text('label').notNull(),
    /** 0 is the ground floor; negative values are basements. */
    floor: integer('floor').notNull().default(0),
    bedrooms: integer('bedrooms'),
    status: text('status').notNull().default('vacant'),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'units_tenant_building_fk',
      columns: [table.tenantId, table.buildingId],
      foreignColumns: [buildings.tenantId, buildings.id],
    }).onDelete('cascade'),
    check('units_label_not_blank', sql`length(btrim(${table.label})) between 1 and 40`),
    check('units_floor_range', sql`${table.floor} between -10 and 200`),
    check(
      'units_bedrooms_range',
      sql`${table.bedrooms} is null or ${table.bedrooms} between 0 and 20`,
    ),
    check('units_status_check', sql`${table.status} in ('vacant', 'occupied')`),
    uniqueIndex('units_tenant_building_label_unique')
      .on(table.tenantId, table.buildingId, table.label)
      .where(sql`deleted_at is null`),
    unique('units_tenant_id_unique').on(table.tenantId, table.id),
    index('units_tenant_building_idx').on(table.tenantId, table.buildingId),
  ],
);

export type Property = typeof properties.$inferSelect;
export type NewProperty = typeof properties.$inferInsert;
export type Building = typeof buildings.$inferSelect;
export type NewBuilding = typeof buildings.$inferInsert;
export type Unit = typeof units.$inferSelect;
export type NewUnit = typeof units.$inferInsert;
