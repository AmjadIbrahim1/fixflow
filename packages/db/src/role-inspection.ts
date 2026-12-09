import { sql } from 'drizzle-orm';

import { rowsOf } from './rows.js';

import type { Database } from './tenant.js';

/**
 * Privileges of the connection that runs cross-tenant scans (P13-T18).
 *
 * Lives next to the role DDL rather than in the worker so the SQL stays in the
 * package that owns raw SQL, and the worker only has to decide what to do with
 * the answer.
 */
export interface DiscoveryRole {
  role: string;
  superuser: boolean;
  bypassesRls: boolean;
}

export async function readDiscoveryRole(db: Database): Promise<DiscoveryRole | undefined> {
  const result = await db.execute(sql`
    select current_user as role,
           r.rolsuper as superuser,
           r.rolbypassrls as "bypassesRls"
      from pg_roles r
     where r.rolname = current_user
  `);

  return rowsOf<DiscoveryRole>(result)[0];
}
