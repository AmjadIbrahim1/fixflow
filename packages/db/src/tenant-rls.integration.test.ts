import { and, eq } from 'drizzle-orm';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  createMembership,
  createOrganization,
  createRole,
  createUser,
  expectPgError,
  grantPermission,
} from '../test/factories.js';
import { startTestDatabase, type TestDatabase } from '../test/helpers/database.js';

import { createDatabase } from './client.js';
import {
  memberRoles,
  organizationMembers,
  organizations,
  rolePermissions,
  roles,
  users,
} from './schema/index.js';
import { withTenant } from './tenant.js';

/**
 * Tenant isolation on the real tables (P3-T3).
 *
 * `tenant.integration.test.ts` proves the *mechanism* with a throwaway probe
 * table. This suite proves the *deployment*: that the policies in
 * `0003_tenant_isolation.sql` are attached to the tables the product actually
 * uses, and that a connection running as `fixflow_app` — the role the API
 * uses — is filtered by them.
 *
 * Rows are seeded as the owner so that each assertion sees a database that
 * genuinely contains two tenants' data. If the isolating layer were removed,
 * every read below would return both.
 */
describe('tenant isolation on product tables', () => {
  let tdb: TestDatabase;
  let appPool: Pool;
  let appDb: ReturnType<typeof createDatabase>;

  beforeAll(async () => {
    tdb = await startTestDatabase();

    // A single-connection pool: the point is to prove that one borrowed
    // connection, reused across tenants, never carries a stale tenant across.
    appPool = new Pool({
      connectionString: tdb.appConnectionString,
      max: 1,
      connectionTimeoutMillis: 15_000,
    });
    appDb = createDatabase(appPool);
  }, 180_000);

  afterAll(async () => {
    await appPool.end();
    await tdb.close();
  });

  beforeEach(async () => {
    await tdb.truncateAll();
  });

  /** Seeds one organisation with an admin member, a role, and a grant. */
  async function seedTenant(label: string) {
    const org = await createOrganization(tdb.db, {
      slug: `tenant-${label}`,
      name: `Tenant ${label}`,
    });
    const user = await createUser(tdb.db, { email: `owner-${label}@example.test` });
    const member = await createMembership(tdb.db, { tenantId: org.id, userId: user.id });
    const role = await createRole(tdb.db, {
      tenantId: org.id,
      name: `Filler ${label}`,
      isSystem: true,
      systemKey: 'org_admin',
    });
    await grantPermission(tdb.db, {
      tenantId: org.id,
      roleId: role.id,
      permissionKey: 'request.assign',
    });
    await tdb.db.insert(memberRoles).values({
      tenantId: org.id,
      memberId: member.id,
      roleId: role.id,
    });
    return { org, user, member, role };
  }

  describe('the runtime role', () => {
    it('cannot bypass row level security', async () => {
      const { rows } = await tdb.pool.query<{ rolbypassrls: boolean }>(
        `select rolbypassrls from pg_roles where rolname = 'fixflow_app'`,
      );
      // A single `alter role ... bypassrls` would silently disable every policy
      // in this file, so it is asserted rather than assumed.
      expect(rows[0]?.rolbypassrls).toBe(false);
    });

    it('cannot create tables, so a stray DDL cannot dodge the policies', async () => {
      await expectPgError(
        appPool.query('create table if not exists sneaky_ddl (id int)'),
        '42501', // insufficient_privilege
      );
    });
  });

  describe('reads', () => {
    it('returns only the current tenant\u2019s rows from every tenant table', async () => {
      const a = await seedTenant('a');
      const b = await seedTenant('b');

      const result = await withTenant(appDb, a.org.id, async (tx) => ({
        roles: await tx.select().from(roles),
        members: await tx.select().from(organizationMembers),
        grants: await tx.select().from(rolePermissions),
        assignments: await tx.select().from(memberRoles),
        orgs: await tx.select().from(organizations),
      }));

      expect(result.roles.map((row) => row.id)).toEqual([a.role.id]);
      expect(result.members.map((row) => row.id)).toEqual([a.member.id]);
      expect(result.grants).toHaveLength(1);
      expect(result.assignments).toHaveLength(1);
      expect(result.orgs.map((row) => row.id)).toEqual([a.org.id]);
      expect(result.members.map((row) => row.id)).not.toContain(b.member.id);
    });

    it('returns zero rows when no tenant context is set', async () => {
      await seedTenant('a');

      const rows = await appDb.transaction((tx) => tx.select().from(organizationMembers));

      expect(rows).toHaveLength(0);
    });

    it('does not leak a tenant across two uses of the same pooled connection', async () => {
      const a = await seedTenant('a');
      const b = await seedTenant('b');

      const seenByA = await withTenant(appDb, a.org.id, (tx) =>
        tx.select({ id: organizationMembers.id }).from(organizationMembers),
      );
      const seenByB = await withTenant(appDb, b.org.id, (tx) =>
        tx.select({ id: organizationMembers.id }).from(organizationMembers),
      );

      expect(seenByA.map((row) => row.id)).toEqual([a.member.id]);
      expect(seenByB.map((row) => row.id)).toEqual([b.member.id]);
    });

    it('still reads global tables without a tenant, because identity is not tenant data', async () => {
      await seedTenant('a');
      await seedTenant('b');

      const rows = await appDb.transaction((tx) => tx.select().from(users));

      expect(rows).toHaveLength(2);
    });
  });

  describe('writes', () => {
    it('cannot insert a row for another tenant', async () => {
      const a = await seedTenant('a');
      const b = await seedTenant('b');

      await expectPgError(
        withTenant(appDb, a.org.id, (tx) =>
          tx.insert(roles).values({ tenantId: b.org.id, name: 'Smuggled' }),
        ),
        '42501', // insufficient_privilege: new row violates row-level security
      );
    });

    it('cannot update or delete another tenant\u2019s row', async () => {
      const a = await seedTenant('a');
      const b = await seedTenant('b');

      const updated = await withTenant(appDb, a.org.id, (tx) =>
        tx.update(roles).set({ name: 'Renamed' }).where(eq(roles.id, b.role.id)).returning(),
      );
      const deleted = await withTenant(appDb, a.org.id, (tx) =>
        tx.delete(organizationMembers).where(eq(organizationMembers.id, b.member.id)).returning(),
      );

      expect(updated).toHaveLength(0);
      expect(deleted).toHaveLength(0);

      // The rows must still be exactly as tenant B left them.
      const stillThere = await tdb.db
        .select()
        .from(roles)
        .where(and(eq(roles.id, b.role.id), eq(roles.name, `Filler b`)));
      expect(stillThere).toHaveLength(1);
    });

    it('refuses writes when no tenant context is set', async () => {
      const a = await seedTenant('a');

      await expectPgError(
        appDb.transaction((tx) => tx.insert(roles).values({ tenantId: a.org.id, name: 'Orphan' })),
        '42501',
      );
    });
  });

  describe('cross-tenant references', () => {
    it('rejects a membership role assignment that mixes two tenants', async () => {
      const a = await seedTenant('a');
      const b = await seedTenant('b');

      // Within tenant A's context the RLS check passes (tenant_id is A), so the
      // thing that must catch this is the composite foreign key (edgeCases E8).
      await expectPgError(
        withTenant(appDb, a.org.id, (tx) =>
          tx
            .insert(memberRoles)
            .values({ tenantId: a.org.id, memberId: a.member.id, roleId: b.role.id }),
        ),
        '23503',
      );
    });
  });

  describe('coverage', () => {
    /**
     * Tables whose tenant is their own identity rather than a `tenant_id`
     * column. Kept explicit so adding one is a decision, not an accident.
     */
    const TENANT_ROOT_TABLES = ['organizations'];

    /**
     * Tables that are deliberately global. Listing them makes "this table has no
     * RLS" an assertion rather than an omission: scoping `users` would hide the
     * row the auth flow needs before any tenant is known.
     */
    const GLOBAL_TABLES = ['users', 'permissions', 'auth_tokens'];

    it('leaves no tenant-owned table without an isolating policy', async () => {
      // The failure this catches is silent: a new table ships, nobody writes a
      // policy, and every tenant can read every row. Asking the catalogue means
      // the next table added to the schema fails here instead of in production.
      const { rows } = await tdb.pool.query<{
        tablename: string;
        rls_enabled: boolean;
        rls_forced: boolean;
        policies: string;
        permissive: number;
        current_tenant_predicates: number;
      }>(
        `select c.relname as tablename,
                c.relrowsecurity as rls_enabled,
                c.relforcerowsecurity as rls_forced,
                coalesce((select string_agg(p.polname, ',') from pg_policy p where p.polrelid = c.oid), '') as policies,
                -- A policy that admits everything satisfies "a policy exists" while
                -- isolating nothing; count the permissive ones explicitly.
                coalesce((select count(*)::int from pg_policy p where p.polrelid = c.oid and p.polpermissive), 0) as permissive,
                -- And the predicate must be the tenant setting, not a constant.
                coalesce((select count(*)::int from pg_policy p
                           where p.polrelid = c.oid
                             and coalesce(pg_get_expr(p.polqual, p.polrelid), '') like '%current_tenant%'), 0) as current_tenant_predicates
           from pg_class c
           join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'public'
            and c.relkind = 'r'
            and (
              c.relname = any($1::text[])
              or exists (
                select 1 from information_schema.columns col
                 where col.table_schema = 'public'
                   and col.table_name = c.relname
                   and col.column_name = 'tenant_id'
              )
            )`,
        [TENANT_ROOT_TABLES],
      );

      expect(rows.length).toBeGreaterThanOrEqual(5);
      for (const row of rows) {
        expect(row.rls_enabled, `${row.tablename} has RLS disabled`).toBe(true);
        expect(row.rls_forced, `${row.tablename} does not force RLS on its owner`).toBe(true);
        expect(row.policies, `${row.tablename} has no policy`).not.toBe('');
        // The two assertions that make the check mean something: a permissive
        // `USING (true)` policy would pass "has a policy" and isolate nothing, and a
        // policy keyed on a constant instead of the session setting would let one
        // tenant read another's rows.
        expect(row.permissive, `${row.tablename} has no RESTRICTIVE policy`).toBeGreaterThan(0);
        expect(
          row.current_tenant_predicates,
          `${row.tablename} has no policy that reads app.current_tenant`,
        ).toBeGreaterThan(0);
      }
    });

    it('keeps the global tables outside every tenant scope', async () => {
      const { rows } = await tdb.pool.query<{ tablename: string; rls_enabled: boolean }>(
        `select c.relname as tablename, c.relrowsecurity as rls_enabled
           from pg_class c
           join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'public' and c.relkind = 'r' and c.relname = any($1::text[])`,
        [GLOBAL_TABLES],
      );

      expect(rows).toHaveLength(GLOBAL_TABLES.length);
      for (const row of rows) {
        expect(row.rls_enabled, `${row.tablename} must stay global`).toBe(false);
      }
    });
  });
});
