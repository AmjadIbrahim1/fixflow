import { eq, sql } from 'drizzle-orm';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createMembership, createOrganization, createUser } from '../test/factories.js';
import { startTestDatabase, type TestDatabase } from '../test/helpers/database.js';

import { createDatabase } from './client.js';
import { organizationDirectory, organizationMembers } from './schema/index.js';
import { withTenant, withUser } from './tenant.js';

/**
 * The two contexts a request can run in (P3-T8).
 *
 * `organization_members` is tenant-owned, so with no tenant set the isolation
 * policy returns nothing — a chicken-and-egg problem, because the *point* of the
 * first query on every authenticated request is to discover which tenant the
 * user belongs to. `0006_self_membership_read.sql` adds one narrow SELECT
 * policy keyed on `app.current_user`; this suite pins what that policy must and
 * must not do.
 *
 * The second subject is the public directory: a table with no tenant column and
 * no row-level security, whose contents are public *by construction*.
 */
describe('identity read and the public directory', () => {
  let tdb: TestDatabase;
  let appPool: Pool;
  let appDb: ReturnType<typeof createDatabase>;

  beforeAll(async () => {
    tdb = await startTestDatabase();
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

  /** Two tenants, each with one member, seeded as the owner (RLS-free). */
  async function seedTwoTenants() {
    const orgA = await createOrganization(tdb.db, { slug: 'org-a', name: 'Org Alpha' });
    const orgB = await createOrganization(tdb.db, { slug: 'org-b', name: 'Org Beta' });
    const userA = await createUser(tdb.db, { email: 'a@example.test' });
    const userB = await createUser(tdb.db, { email: 'b@example.test' });
    const memberA = await createMembership(tdb.db, { tenantId: orgA.id, userId: userA.id });
    const memberB = await createMembership(tdb.db, { tenantId: orgB.id, userId: userB.id });
    return { orgA, orgB, userA, userB, memberA, memberB };
  }

  it('lets a user read their own membership with no tenant context', async () => {
    const { orgA, userA, memberA } = await seedTwoTenants();

    const rows = await withUser(appDb, userA.id, (tx) =>
      tx.select().from(organizationMembers).where(eq(organizationMembers.userId, userA.id)),
    );

    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).toBe(memberA.id);
    expect(rows[0]?.tenantId).toBe(orgA.id);
  });

  it('does not expose another user’s membership, even inside the same tenant', async () => {
    const { orgA, userA, userB } = await seedTwoTenants();
    // A second member of tenant A, to prove the policy keys on the user.
    await createMembership(tdb.db, { tenantId: orgA.id, userId: userB.id });

    const rows = await withUser(appDb, userA.id, (tx) => tx.select().from(organizationMembers));

    expect(rows).toHaveLength(1);
    expect(rows[0]?.userId).toBe(userA.id);
  });

  it('grants no write through the identity context', async () => {
    const { userA, memberA } = await seedTwoTenants();

    const updated = await withUser(appDb, userA.id, (tx) =>
      tx
        .update(organizationMembers)
        .set({ status: 'suspended' })
        .where(eq(organizationMembers.id, memberA.id))
        .returning({ id: organizationMembers.id }),
    );
    const deleted = await withUser(appDb, userA.id, (tx) =>
      tx
        .delete(organizationMembers)
        .where(eq(organizationMembers.id, memberA.id))
        .returning({ id: organizationMembers.id }),
    );

    expect(updated).toHaveLength(0);
    expect(deleted).toHaveLength(0);

    // Still there, and still active, because the app role never saw the row.
    const { rows } = await tdb.pool.query<{ status: string }>(
      'select status from organization_members where id = $1',
      [memberA.id],
    );
    expect(rows[0]?.status).toBe('active');
  });

  it('keeps the tenant’s own view of its members intact', async () => {
    const { orgA, userA, userB } = await seedTwoTenants();
    await createMembership(tdb.db, { tenantId: orgA.id, userId: userB.id });

    const rows = await withTenant(appDb, orgA.id, (tx) => tx.select().from(organizationMembers));

    // Both members of tenant A, and nobody from tenant B: the new SELECT policy
    // is permissive alongside isolation, so it must not narrow the old one.
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((row) => row.userId))).toEqual(new Set([userA.id, userB.id]));
  });

  it('keeps the public directory free of row-level security', async () => {
    const { rows } = await tdb.pool.query<{ relrowsecurity: boolean }>(
      `select relrowsecurity from pg_class where relname = 'organization_directory'`,
    );

    // Public by construction: the table holds nothing that is not ours to
    // publish, so there is no policy to get wrong.
    expect(rows[0]?.relrowsecurity).toBe(false);
  });

  it('serves a name search with no tenant context', async () => {
    const orgA = await createOrganization(tdb.db, { slug: 'al-nile-tower', name: 'Al Nile Tower' });
    const orgB = await createOrganization(tdb.db, { slug: 'giza-offices', name: 'Giza Offices' });
    await tdb.db.insert(organizationDirectory).values([
      { organizationId: orgA.id, name: orgA.name, slug: orgA.slug },
      { organizationId: orgB.id, name: orgB.name, slug: orgB.slug },
    ]);

    const rows = await appDb
      .select({ slug: organizationDirectory.slug, name: organizationDirectory.name })
      .from(organizationDirectory)
      .where(sql`lower(${organizationDirectory.name}) like ${'%tower%'}`);

    expect(rows).toEqual([{ slug: 'al-nile-tower', name: 'Al Nile Tower' }]);
  });
});
