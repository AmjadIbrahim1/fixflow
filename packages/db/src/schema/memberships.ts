import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';

import { organizations } from './organizations.js';
import { users } from './users.js';

/**
 * Links a global user to a tenant. This is the only place the two identity
 * models meet, and it is the row the tenant resolver loads at the start of
 * every authenticated request.
 *
 * `status` distinguishes an invitation that has not been accepted yet
 * (`pending`) from a live membership (`active`) and a settled one
 * (`suspended`). `joined_at` stays null until the user actually accepts, so
 * "member since" is not a lie for people who never clicked the email.
 *
 * Deliberate absence: there is **not** a `unique(user_id)` constraint. Rule R1
 * (one tenant per user in the MVP) is enforced in the service layer, because
 * multi-tenant membership is the announced next step and a DB-level unique
 * would make it a destructive migration. `unique(tenant_id, user_id)` still
 * guarantees a user cannot hold two memberships in the *same* tenant.
 *
 * `unique(tenant_id, id)` exists so child tables can reference a membership
 * with a composite foreign key — which is what makes it impossible for a
 * tenant A row to point at a tenant B membership (edgeCases E8).
 */
export const organizationMembers = pgTable(
  'organization_members',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    status: text('status').notNull().default('active'),
    /**
     * Whether this person can take new work right now (edgeCases Q50).
     *
     * Deliberately a column rather than a role: a technician on leave is still a
     * technician, and auto-assignment (P6-T4) must exclude them without changing
     * what they are allowed to do the day they return.
     */
    availability: text('availability').notNull().default('available'),
    joinedAt: timestamp('joined_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'organization_members_status_check',
      sql`${table.status} in ('pending', 'active', 'suspended')`,
    ),
    check(
      'organization_members_availability_check',
      sql`${table.availability} in ('available', 'unavailable')`,
    ),
    unique('organization_members_tenant_user_unique').on(table.tenantId, table.userId),
    unique('organization_members_tenant_id_unique').on(table.tenantId, table.id),
    // "Which tenant does this user belong to?" is asked on every login.
    index('organization_members_user_id_idx').on(table.userId),
  ],
);

export type OrganizationMember = typeof organizationMembers.$inferSelect;
export type NewOrganizationMember = typeof organizationMembers.$inferInsert;
