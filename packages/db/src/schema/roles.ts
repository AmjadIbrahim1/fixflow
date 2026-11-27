import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import { organizationMembers } from './memberships.js';
import { organizations } from './organizations.js';
import { permissions } from './permissions.js';

/**
 * A tenant-defined bundle of permissions ("Manager", "Night Shift").
 *
 * Roles are data, not code: a tenant can invent one without a deployment. The
 * six roles that ship with the product are marked `is_system` so the service
 * layer can refuse to rename or delete them — otherwise a tenant could delete
 * "Org Admin" and lock itself out of its own workspace.
 *
 * `is_disabled` is the emergency brake. A disabled role grants nothing at all,
 * including permissions it still lists: disable is checked before the grants are
 * read, so an operator reacting to an incident does not have to reason about
 * which rows still point at the role (edgeCases Q19).
 */
export const roles = pgTable(
  'roles',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description'),
    isSystem: boolean('is_system').notNull().default(false),
    /**
     * Stable, code-facing identifier for a system role (`org_admin`,
     * `technician`, ...). Null for tenant-created roles.
     *
     * The service layer needs to find "the technician role" without depending
     * on a display name a human could have typed differently, and P10 has to
     * protect specific roles from deletion. `name` is for people, this is for
     * code.
     */
    systemKey: text('system_key'),
    isDisabled: boolean('is_disabled').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('roles_name_not_blank', sql`length(btrim(${table.name})) between 1 and 60`),
    // A role is either a system role (and therefore identified by a key) or a
    // tenant role (and therefore has none). Half-set rows are rejected so the
    // service never has to guess which lookup strategy applies.
    check(
      'roles_system_key_consistency',
      sql`(${table.isSystem} and ${table.systemKey} is not null and ${table.systemKey} ~ '^[a-z_]+$')
          or (not ${table.isSystem} and ${table.systemKey} is null)`,
    ),
    unique('roles_tenant_name_unique').on(table.tenantId, table.name),
    unique('roles_tenant_system_key_unique').on(table.tenantId, table.systemKey),
    // Composite target for every child that must stay inside the same tenant.
    unique('roles_tenant_id_unique').on(table.tenantId, table.id),
    index('roles_tenant_id_idx').on(table.tenantId),
  ],
);

/**
 * The grant table: which permission each role carries, and whether it carries
 * it as `allow` or `deny`.
 *
 * Deny rows are first-class on purpose. Without them the only way to remove a
 * permission from someone holding two roles is to take a role away from them,
 * which also removes everything else that role granted. `evaluatePermissions`
 * lets an explicit deny override any allow, so "Manager, but may not close
 * requests" is expressible (edgeCases Q19).
 *
 * The composite foreign key means a grant cannot reference a role from another
 * tenant even if a bug hands the service the wrong id (edgeCases E8).
 */
export const rolePermissions = pgTable(
  'role_permissions',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    roleId: uuid('role_id').notNull(),
    permissionKey: text('permission_key')
      .notNull()
      .references(() => permissions.key, { onDelete: 'restrict' }),
    effect: text('effect').notNull().default('allow'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.roleId, table.permissionKey], name: 'role_permissions_pkey' }),
    check('role_permissions_effect_check', sql`${table.effect} in ('allow', 'deny')`),
    foreignKey({
      columns: [table.tenantId, table.roleId],
      foreignColumns: [roles.tenantId, roles.id],
      name: 'role_permissions_role_fk',
    }).onDelete('cascade'),
    index('role_permissions_tenant_id_idx').on(table.tenantId),
  ],
);

/**
 * Assigns roles to a membership. Membership is the subject, not the user, so a
 * role is always scoped to the tenant where it was granted.
 *
 * A member can hold several roles at once; the union of their `allow` rows is
 * the effective grant set, minus any `deny`.
 */
export const memberRoles = pgTable(
  'member_roles',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    memberId: uuid('member_id').notNull(),
    roleId: uuid('role_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.memberId, table.roleId], name: 'member_roles_pkey' }),
    foreignKey({
      columns: [table.tenantId, table.memberId],
      foreignColumns: [organizationMembers.tenantId, organizationMembers.id],
      name: 'member_roles_member_fk',
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.tenantId, table.roleId],
      foreignColumns: [roles.tenantId, roles.id],
      name: 'member_roles_role_fk',
    }).onDelete('cascade'),
    index('member_roles_tenant_id_idx').on(table.tenantId),
    index('member_roles_role_id_idx').on(table.roleId),
  ],
);

export type Role = typeof roles.$inferSelect;
export type NewRole = typeof roles.$inferInsert;
export type RolePermission = typeof rolePermissions.$inferSelect;
export type NewRolePermission = typeof rolePermissions.$inferInsert;
export type MemberRole = typeof memberRoles.$inferSelect;
export type NewMemberRole = typeof memberRoles.$inferInsert;
