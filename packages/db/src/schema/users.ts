import { sql } from 'drizzle-orm';
import {
  boolean,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

/**
 * Users are a global identity, independent of any organization.
 *
 * A person exists once in the system and is linked to organizations through
 * `organization_members`. This is what allows the same person to hold different
 * roles in different organizations later, even while the MVP enforces a single
 * active membership per user at the service layer.
 *
 * Email uniqueness is case-insensitive: `a@b.co` and `A@B.co` are one account,
 * enforced by the unique index on `lower(email)`. Storing the original casing
 * preserves how the person wrote it for display in email headers.
 */
export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    email: text('email').notNull(),
    /** Argon2id hash. Never a plaintext password, never a reversible digest. */
    passwordHash: text('password_hash').notNull(),
    name: text('name').notNull(),
    /** Recipient language for email and the default UI locale on sign-in. */
    locale: text('locale').notNull().default('ar'),
    emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
    /**
     * Set when a provider reports a hard bounce or a complaint. Sending stops
     * and admins see the flag, rather than the address silently failing forever.
     */
    emailInvalid: boolean('email_invalid').notNull().default(false),
    status: text('status').notNull().default('active'),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('users_email_lower_unique').on(sql`lower(${table.email})`),
    index('users_status_idx').on(table.status),
  ],
);

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
