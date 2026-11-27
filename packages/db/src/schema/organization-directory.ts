import { sql } from 'drizzle-orm';
import { index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

import { organizations } from './organizations.js';

/**
 * The public face of a tenant: the only thing a stranger may learn about an
 * organization before joining it (edgeCases Q9).
 *
 * Why a separate table and not a policy on `organizations`: row-level security
 * on `organizations` is `FORCE`d and keyed on the tenant's own id, which is
 * exactly what makes cross-tenant reads impossible — including for the person
 * searching for the organization they want to join. A "public read" policy there
 * would expose every column of every tenant to any code path that sets the flag,
 * and `settings` is tenant configuration that has no business being public.
 *
 * Here the public surface *is* the schema: there is no column to leak. The table
 * is written by the service in the same transaction that creates or renames an
 * organization, so it cannot drift, and it carries no row-level security because
 * everything in it is deliberately world-readable.
 *
 * Deliberate absence: no member counts, no addresses, no contact details, no
 * timestamps of activity. Search is a directory, not analytics (edgeCases Q9).
 */
export const organizationDirectory = pgTable(
  'organization_directory',
  {
    organizationId: uuid('organization_id')
      .primaryKey()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Search is `lower(name) like '%q%'`; without this index every keystroke is a
    // sequential scan over every tenant in the product.
    index('organization_directory_name_lower_idx').on(sql`lower(${table.name})`),
    index('organization_directory_slug_idx').on(table.slug),
  ],
);

export type OrganizationDirectoryEntry = typeof organizationDirectory.$inferSelect;
export type NewOrganizationDirectoryEntry = typeof organizationDirectory.$inferInsert;
