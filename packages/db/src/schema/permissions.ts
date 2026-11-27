import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp } from 'drizzle-orm/pg-core';

/**
 * The global permission catalog.
 *
 * This is the one table in the system that is deliberately *not* tenant-scoped:
 * a permission is a code-level capability (`request.assign`), identical for
 * every tenant. Keeping it global means the set of things a role can be granted
 * is enforced by a foreign key instead of by hoping the API validates strings.
 *
 * Rows are inserted by migration only. There is no runtime endpoint that adds a
 * permission, because a permission with no code behind it is a UI lie.
 */
export const permissions = pgTable(
  'permissions',
  {
    key: text('key').primaryKey(),
    description: text('description').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // `domain.action`: lowercase, one dot. Anything else is a typo that would
    // otherwise reach the evaluator and silently never match. The double
    // backslash is required: a single one is consumed by the JS template
    // literal and the emitted constraint would accept any character.
    check('permissions_key_format', sql`${table.key} ~ '^[a-z_]+(\\.[a-z_]+)+$'`),
    index('permissions_key_prefix_idx').on(table.key),
  ],
);

export type Permission = typeof permissions.$inferSelect;
export type NewPermission = typeof permissions.$inferInsert;
