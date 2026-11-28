import { sql } from 'drizzle-orm';
import {
  boolean,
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

import { organizationMembers } from './memberships.js';
import { organizations } from './organizations.js';
import { units } from './properties.js';

/**
 * Who lives in or owns a unit (R7, edgeCases E35).
 *
 * This table exists because "which unit does this resident belong to?" is not a
 * field: a landlord can own several units, a family can occupy one, and a unit
 * can change hands without the person's history disappearing. A single column on
 * `units` could express none of that.
 *
 * `member_id` points at the **membership**, not at `users`. That is the whole
 * point: a plain `user_id` would happily name a user who belongs to a different
 * tenant, because the global `users` table knows nothing about tenancy. Here the
 * composite foreign key `(tenant_id, member_id)` makes "this person is a member
 * of this tenant" a database fact rather than a promise the service makes. It
 * also survives removal from the organization, because a removed member is
 * suspended, never deleted (R22).
 *
 * No `deleted_at`: membership of a unit is a join row, and R3 keeps soft delete
 * for business entities. Unlinking someone deletes the link, which is what that
 * action means.
 *
 * `is_primary` marks the unit's main contact (the person a request from that unit
 * should come from). At most one per unit, enforced by a partial unique index
 * rather than by application care.
 */
export const unitMembers = pgTable(
  'unit_members',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    unitId: uuid('unit_id').notNull(),
    memberId: uuid('member_id').notNull(),
    relation: text('relation').notNull().default('occupant'),
    isPrimary: boolean('is_primary').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'unit_members_tenant_unit_fk',
      columns: [table.tenantId, table.unitId],
      foreignColumns: [units.tenantId, units.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'unit_members_tenant_member_fk',
      columns: [table.tenantId, table.memberId],
      foreignColumns: [organizationMembers.tenantId, organizationMembers.id],
    }).onDelete('cascade'),
    check('unit_members_relation_check', sql`${table.relation} in ('owner', 'tenant', 'occupant')`),
    unique('unit_members_tenant_unit_member_unique').on(
      table.tenantId,
      table.unitId,
      table.memberId,
    ),
    uniqueIndex('unit_members_one_primary_per_unit')
      .on(table.tenantId, table.unitId)
      .where(sql`is_primary`),
    index('unit_members_tenant_member_idx').on(table.tenantId, table.memberId),
  ],
);

export type UnitMember = typeof unitMembers.$inferSelect;
export type NewUnitMember = typeof unitMembers.$inferInsert;
