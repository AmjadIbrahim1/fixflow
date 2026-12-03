import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

import { organizations } from './organizations.js';

/**
 * Every slug a tenant has ever held, so an old link keeps working (edgeCases
 * Q16).
 *
 * Renaming an organization must not break the client's bookmarks, the guards'
 * internal links, or a resident's saved page: `/o/<slug>` is a public address,
 * and an address that 404s after an administrative rename is the kind of defect
 * that gets blamed on "the system" for months.
 *
 * Why this table has no row-level security, when every other tenant table does:
 * the lookup has to work **before** a tenant context exists. A visitor following
 * a link is not a member yet, so the only context available is the slug itself —
 * exactly the ordering problem `organization_directory` solves for search, and
 * the same answer applies. What this table holds is what the directory already
 * publishes: an organization id and a handle. There is no column here to leak.
 *
 * The slug is the primary key, which makes the reservation a database guarantee:
 * two tenants cannot both claim the same historical handle. Keeping the history
 * disjoint from the live handles is the service's job (`slug_history` is
 * consulted on rename and on creation), because no single constraint can span
 * two tables — documented, and covered by a test.
 */
export const slugHistory = pgTable(
  'slug_history',
  {
    /** The handle as it was, lowercase and already format-checked when it was live. */
    slug: text('slug').primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    /** When the tenant stopped using this handle (or started, for the first row). */
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Resolving one organization's history (and the purge's cascade) reads by
    // organization; the primary key only serves lookups by slug.
    index('slug_history_organization_id_idx').on(table.organizationId),
    check('slug_history_slug_format', sql`${table.slug} ~ '^[a-z0-9]+(-[a-z0-9]+)*$'`),
  ],
);

export type SlugHistoryEntry = typeof slugHistory.$inferSelect;
export type NewSlugHistoryEntry = typeof slugHistory.$inferInsert;
