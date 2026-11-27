import { sql } from 'drizzle-orm';
import { check, index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

/**
 * An organization is a tenant: every other business row in the system belongs
 * to exactly one of these, and the RLS policies key off `organizations.id`.
 *
 * `slug` is the human-readable tenant handle used in URLs and in the
 * "which workspace am I in" switcher. It is validated in the database with a
 * CHECK constraint rather than only in the service layer: a slug is part of a
 * public URL, so uppercase, spaces, or a leading hyphen would produce links
 * that are ambiguous or break when pasted into a browser.
 *
 * `settings` holds tenant-scoped configuration that is not worth a column each
 * (working hours, notification toggles, branding). It is `jsonb` so it can grow
 * without a migration, and defaults to an empty object so readers never have to
 * branch on null.
 *
 * Soft deletion is two-phase: `deleted_at` hides the tenant immediately, and
 * `deleted_grace_until` marks the end of the window before the purge job
 * removes its data (edgeCases E17). Both are nullable; a live tenant has
 * neither set.
 */
export const organizations = pgTable(
  'organizations',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    name: text('name').notNull(),
    slug: text('slug').notNull().unique(),
    /** IANA zone used for SLA clocks, due dates, and report boundaries. */
    timezone: text('timezone').notNull().default('Africa/Cairo'),
    settings: jsonb('settings').notNull().default(sql`'{}'::jsonb`),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    deletedGraceUntil: timestamp('deleted_grace_until', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Lowercase alphanumerics, single hyphens between segments, 2-48 chars.
    // Rejects uppercase, spaces, leading/trailing/double hyphens in one place.
    check(
      'organizations_slug_format',
      sql`${table.slug} ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(${table.slug}) between 2 and 48`,
    ),
    check(
      'organizations_name_not_blank',
      sql`length(btrim(${table.name})) between 1 and 120`,
    ),
    index('organizations_deleted_at_idx').on(table.deletedAt),
  ],
);

export type Organization = typeof organizations.$inferSelect;
export type NewOrganization = typeof organizations.$inferInsert;
