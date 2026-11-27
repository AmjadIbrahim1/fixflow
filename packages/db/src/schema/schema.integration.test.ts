import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  createMembership,
  createOrganization,
  createUser,
  expectPgError,
} from '../../test/factories.js';
import { startTestDatabase, type TestDatabase } from '../../test/helpers/database.js';

import { organizationMembers, organizations, users } from './index.js';

/**
 * Schema-level guarantees for the identity tables (P3-T1).
 *
 * These assertions live against a real PostgreSQL instance because every one of
 * them is enforced by the database itself: a check constraint, a unique index,
 * or a foreign key. A unit test with a fake driver would assert that we wrote
 * a Drizzle object, not that the database would refuse the write.
 */
describe('identity schema', () => {
  let tdb: TestDatabase;

  beforeAll(async () => {
    tdb = await startTestDatabase();
  }, 180_000);

  afterAll(async () => {
    await tdb.close();
  });

  beforeEach(async () => {
    await tdb.truncateAll();
  });

  describe('organizations', () => {
    it('applies the documented defaults', async () => {
      const org = await createOrganization(tdb.db, { name: 'Cairo Clinic', slug: 'cairo-clinic' });

      expect(org.timezone).toBe('Africa/Cairo');
      expect(org.settings).toEqual({});
      expect(org.deletedAt).toBeNull();
      expect(org.deletedGraceUntil).toBeNull();
    });

    it('rejects a duplicate slug', async () => {
      await createOrganization(tdb.db, { slug: 'acme' });

      await expectPgError(
        createOrganization(tdb.db, { slug: 'acme' }),
        '23505', // unique_violation
      );
    });

    it.each([
      ['uppercase', 'Acme'],
      ['a space', 'acme corp'],
      ['a leading hyphen', '-acme'],
      ['a trailing hyphen', 'acme-'],
      ['a double hyphen', 'acme--corp'],
      ['an underscore', 'acme_corp'],
      ['a single character', 'a'],
    ])('rejects a slug containing %s', async (_label, slug) => {
      await expectPgError(createOrganization(tdb.db, { slug }), '23514');
    });

    it('rejects a whitespace-only name', async () => {
      await expectPgError(createOrganization(tdb.db, { name: '   ' }), '23514');
    });
  });

  describe('users', () => {
    it('treats email as case-insensitive', async () => {
      await createUser(tdb.db, { email: 'Owner@Example.test' });

      await expectPgError(createUser(tdb.db, { email: 'owner@example.TEST' }), '23505');
    });

    it('keeps the original casing for display', async () => {
      const user = await createUser(tdb.db, { email: 'Mixed.Case@Example.test' });

      expect(user.email).toBe('Mixed.Case@Example.test');
      expect(user.emailInvalid).toBe(false);
      expect(user.locale).toBe('ar');
    });
  });

  describe('organization_members', () => {
    it('links a user to a tenant as an active member with no join date yet', async () => {
      const org = await createOrganization(tdb.db);
      const user = await createUser(tdb.db);

      const member = await createMembership(tdb.db, { tenantId: org.id, userId: user.id });

      expect(member.status).toBe('active');
      expect(member.joinedAt).toBeNull();
    });

    it('rejects the same user joining the same tenant twice', async () => {
      const org = await createOrganization(tdb.db);
      const user = await createUser(tdb.db);
      await createMembership(tdb.db, { tenantId: org.id, userId: user.id });

      await expectPgError(
        createMembership(tdb.db, { tenantId: org.id, userId: user.id }),
        '23505',
      );
    });

    it('allows a user to hold memberships in two tenants, because R1 is a service rule', async () => {
      // The MVP allows one active tenant per user (rule R1). That is *not*
      // enforced here on purpose: multi-tenant membership is the next milestone,
      // and a DB unique on user_id would make removing R1 a destructive migration.
      const user = await createUser(tdb.db);
      const first = await createOrganization(tdb.db);
      const second = await createOrganization(tdb.db);

      await createMembership(tdb.db, { tenantId: first.id, userId: user.id });
      await createMembership(tdb.db, { tenantId: second.id, userId: user.id });

      const rows = await tdb.db
        .select()
        .from(organizationMembers)
        .where(eq(organizationMembers.userId, user.id));

      expect(rows).toHaveLength(2);
    });

    it('rejects an unknown status', async () => {
      const org = await createOrganization(tdb.db);
      const user = await createUser(tdb.db);

      await expectPgError(
        createMembership(tdb.db, { tenantId: org.id, userId: user.id, status: 'owner' }),
        '23514',
      );
    });

    it('rejects a membership pointing at a tenant that does not exist', async () => {
      const user = await createUser(tdb.db);

      await expectPgError(
        createMembership(tdb.db, {
          tenantId: '00000000-0000-7000-8000-000000000000',
          userId: user.id,
        }),
        '23503', // foreign_key_violation
      );
    });

    it('deletes memberships when the tenant is deleted', async () => {
      const org = await createOrganization(tdb.db);
      const user = await createUser(tdb.db);
      await createMembership(tdb.db, { tenantId: org.id, userId: user.id });

      await tdb.db.delete(organizations).where(eq(organizations.id, org.id));

      const rows = await tdb.db
        .select()
        .from(organizationMembers)
        .where(eq(organizationMembers.userId, user.id));
      expect(rows).toHaveLength(0);
    });

    it('exposes a composite unique key so children can reference (tenant_id, id)', async () => {
      // Child tables use a composite FK on (tenant_id, <parent>_id) so a row in
      // tenant A physically cannot point at a tenant B parent (edgeCases E8).
      // Postgres only allows that reference if this unique constraint exists.
      const { rows } = await tdb.pool.query<{ conname: string }>(
        `select conname from pg_constraint
          where conrelid = 'organization_members'::regclass and contype = 'u'`,
      );
      expect(rows.map((row) => row.conname)).toContain('organization_members_tenant_id_unique');
    });
  });

  it('rejects an organization member row that inherits no tenant context', async () => {
    // Guard for a future refactor: the tenant column must stay NOT NULL, because
    // a null tenant would make the RLS predicate resolve to NULL and hide rows
    // from everyone instead of isolating them.
    const { rows } = await tdb.pool.query<{ is_nullable: string }>(
      `select is_nullable from information_schema.columns
        where table_name = 'organization_members' and column_name = 'tenant_id'`,
    );
    expect(rows[0]?.is_nullable).toBe('NO');
  });

  it('keeps users global, outside every tenant scope', async () => {
    const columns = await tdb.pool.query<{ column_name: string }>(
      `select column_name from information_schema.columns where table_name = 'users'`,
    );
    const names = columns.rows.map((row) => row.column_name);

    expect(names).not.toContain('tenant_id');
    expect(names).not.toContain('organization_id');
  });

  it('still stores the users table it started with', async () => {
    const user = await createUser(tdb.db, { name: 'Ada Lovelace' });
    const found = await tdb.db.select().from(users).where(eq(users.id, user.id));
    expect(found[0]?.name).toBe('Ada Lovelace');
  });
});
