import { sql } from 'drizzle-orm';
import {
  check,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { users } from './users.js';

/**
 * Single-use, expiring tokens: email verification, password reset, and email
 * change confirmation.
 *
 * Only the **hash** is stored. A raw token is a bearer credential for exactly
 * the same duration it is valid, so a database leak must not hand an attacker
 * working links: with SHA-256 of a 256-bit random value, the stored row is
 * useless. The raw value exists only in the email.
 *
 * These rows are global, not tenant-scoped: a user who has not accepted an
 * invitation yet has no tenant, and password reset must work for someone whose
 * membership is pending. There is no tenant to isolate them by.
 */
export const authTokens = pgTable(
  'auth_tokens',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    purpose: text('purpose').notNull(),
    /** SHA-256 of the raw token, hex. Never the raw token itself. */
    tokenHash: text('token_hash').notNull().unique(),
    /** Purpose-specific data, e.g. the newly requested address for a change. */
    payload: jsonb('payload'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'auth_tokens_purpose_check',
      sql`${table.purpose} in ('email_verification', 'password_reset', 'email_change')`,
    ),
    // A token that has been used is spent forever; the timestamp doubles as the
    // audit record of *when*, which a boolean would lose.
    check(
      'auth_tokens_used_after_created',
      sql`${table.usedAt} is null or ${table.usedAt} >= ${table.createdAt}`,
    ),
    index('auth_tokens_user_purpose_idx').on(table.userId, table.purpose),
    index('auth_tokens_expires_at_idx').on(table.expiresAt),
    // At most one *live* token per purpose: a second "resend" must supersede the
    // first rather than leave two valid links in two different inboxes.
    uniqueIndex('auth_tokens_live_per_purpose_unique')
      .on(table.userId, table.purpose)
      .where(sql`${table.usedAt} is null`),
  ],
);

export type AuthToken = typeof authTokens.$inferSelect;
export type NewAuthToken = typeof authTokens.$inferInsert;
