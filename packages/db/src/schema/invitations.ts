import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { organizations } from './organizations.js';
import { roles } from './roles.js';
import { users } from './users.js';

/**
 * A manager's offer of membership, before the person has an account (P10-T2).
 *
 * Why this is not a `pending` membership: `organization_members.user_id` is
 * `NOT NULL`, and inviting `technician@example.com` before they have ever signed
 * up cannot invent a user row. A pending membership is a *person* asking to
 * join; an invitation is a *tenant* asking a person. Both end in the same
 * `active` membership, but only one of them can exist without a user.
 *
 * Only the **hash** of the token is stored, for the same reason
 * `auth_tokens.token_hash` is: the raw value is a bearer credential for seven
 * days, so a database dump must not hand out working links. The raw token exists
 * in the email and nowhere else.
 *
 * One live invitation per address per tenant, enforced by a partial unique
 * index: a second "resend" revokes the first row and inserts a new one, so the
 * history stays and two valid links can never exist at once. `accepted_at` and
 * `revoked_at` both leave the live set, which is what lets the index be partial
 * rather than a rule the service has to remember.
 *
 * `unique(tenant_id, id)` is absent on purpose: nothing references an invitation
 * by composite key yet, and the role link already uses `(tenant_id, role_id)`.
 */
export const invitations = pgTable(
  'invitations',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    /** Always lower-cased by the service and by the CHECK below. */
    email: text('email').notNull(),
    /** The role the invitee gets on acceptance; defaults to `resident`. */
    roleId: uuid('role_id').notNull(),
    /** SHA-256 of the raw token, hex. Never the raw token itself. */
    tokenHash: text('token_hash').notNull(),
    invitedBy: uuid('invited_by')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Seven days after issue (edgeCases Q12). */
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // `a@b.co` and `A@B.co` are one mailbox; accepting either casing must find
    // the same row, and a case difference must not allow a second live invite.
    check('invitations_email_lowercase', sql`${table.email} = lower(${table.email})`),
    check(
      'invitations_email_shape',
      sql`length(${table.email}) between 3 and 254 and position('@' in ${table.email}) > 1`,
    ),
    // A settled invitation cannot be settled twice, and expiry is never before
    // issue. Both are cheap constraints that make a service bug a database error.
    check(
      'invitations_settled_once',
      sql`(${table.acceptedAt} is null or ${table.revokedAt} is null)`,
    ),
    check('invitations_expiry_after_issue', sql`${table.expiresAt} > ${table.createdAt}`),
    foreignKey({
      columns: [table.tenantId, table.roleId],
      foreignColumns: [roles.tenantId, roles.id],
      name: 'invitations_role_fk',
    }).onDelete('cascade'),
    uniqueIndex('invitations_token_hash_unique').on(table.tokenHash),
    // At most one live invitation per address per tenant. Resend revokes, it does
    // not overwrite: the old row is the record of a link that was sent and then
    // invalidated, which is what makes `410 TOKEN_USED` answerable.
    uniqueIndex('invitations_live_email_unique')
      .on(table.tenantId, table.email)
      .where(sql`${table.acceptedAt} is null and ${table.revokedAt} is null`),
    index('invitations_tenant_created_idx').on(table.tenantId, table.createdAt),
    index('invitations_expires_at_idx').on(table.expiresAt),
  ],
);

export type Invitation = typeof invitations.$inferSelect;
export type NewInvitation = typeof invitations.$inferInsert;
