import { verify } from '@node-rs/argon2';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { startTestDatabase, type TestDatabase } from '../../test/helpers/database.js';
import { listExpiredSandboxOrganizationIds, purgeOrganizations } from '../cleanup.js';
import * as schema from '../schema/index.js';
import { withTenant } from '../tenant.js';

import {
  SANDBOX_REQUEST_QUOTA,
  SANDBOX_SLUG_PREFIX,
  SANDBOX_TTL_MS,
  createSandboxTenant,
} from './sandbox.js';

/**
 * The sandbox tenant (P13-T6 / edge Q99-Q100).
 *
 * The plan's verify line is "a sandbox login works and its tenant disappears
 * after expiry". Over a real PostgreSQL this file proves both halves:
 *
 *  - the credentials the endpoint returns are a real account (the stored hash
 *    verifies), with an active `org_admin` membership, a unit to file against,
 *    and a store that is already usable;
 *  - once the clock passes the stored `expiresAt`, the sweep lists the tenant and
 *    the existing purge removes it — cascade and all.
 */
let testDb: TestDatabase;

beforeAll(async () => {
  testDb = await startTestDatabase();
}, 180_000);

afterAll(async () => {
  await testDb.close();
});

describe('createSandboxTenant', () => {
  it('returns a login the visitor can actually use', async () => {
    const now = new Date('2026-12-05T10:00:00.000Z');
    const sandbox = await createSandboxTenant(testDb.db, { now });

    const [user] = await testDb.db
      .select({ hash: schema.users.passwordHash, verified: schema.users.emailVerifiedAt })
      .from(schema.users)
      .where(eq(schema.users.email, sandbox.email));

    expect(user).toBeDefined();
    // The address is returned exactly once, so the only proof that matters is
    // that the stored hash accepts the returned password.
    await expect(verify(user?.hash ?? '', sandbox.password)).resolves.toBe(true);
    expect(user?.verified).not.toBeNull();

    // A domain that cannot receive: even a mis-set MAIL_DRIVER cannot mail a
    // stranger from a demo session (edge Q100).
    expect(sandbox.email.endsWith('@sandbox.demo')).toBe(true);
  });

  it('gives the visitor an active org_admin membership and something to file against', async () => {
    const sandbox = await createSandboxTenant(testDb.db);
    const tenantId = sandbox.tenantId;

    expect(sandbox.organizationSlug.startsWith(SANDBOX_SLUG_PREFIX)).toBe(true);

    const rows = await withTenant(testDb.db, tenantId, async (tx) => {
      const members = await tx
        .select({ id: schema.organizationMembers.id, status: schema.organizationMembers.status })
        .from(schema.organizationMembers)
        .where(eq(schema.organizationMembers.tenantId, tenantId));

      const roles = await tx
        .select({ id: schema.roles.id, systemKey: schema.roles.systemKey })
        .from(schema.roles)
        .where(eq(schema.roles.tenantId, tenantId));

      const assignments = await tx
        .select({ roleId: schema.memberRoles.roleId })
        .from(schema.memberRoles)
        .where(eq(schema.memberRoles.tenantId, tenantId));

      const units = await tx
        .select({ id: schema.units.id })
        .from(schema.units)
        .where(eq(schema.units.tenantId, tenantId));

      const links = await tx
        .select({ unitId: schema.unitMembers.unitId })
        .from(schema.unitMembers)
        .where(eq(schema.unitMembers.tenantId, tenantId));

      const categories = await tx
        .select({ id: schema.maintenanceCategories.id })
        .from(schema.maintenanceCategories)
        .where(eq(schema.maintenanceCategories.tenantId, tenantId));

      const policies = await tx
        .select({ id: schema.slaPolicies.id })
        .from(schema.slaPolicies)
        .where(eq(schema.slaPolicies.tenantId, tenantId));

      return { members, roles, assignments, units, links, categories, policies };
    });

    expect(rows.members).toHaveLength(1);
    expect(rows.members[0]?.status).toBe('active');
    expect(rows.roles).toHaveLength(6);
    expect(rows.assignments).toHaveLength(1);

    const adminRole = rows.roles.find((role) => role.systemKey === 'org_admin');
    expect(rows.assignments[0]?.roleId).toBe(adminRole?.id);

    expect(rows.units).toHaveLength(1);
    expect(rows.links).toHaveLength(1);
    expect(rows.categories).toHaveLength(2);
    // Without a policy a sandbox request has no clock, which looks like a bug on
    // the demo screen.
    expect(rows.policies).toHaveLength(1);
  });

  it('stores the expiry and the quota where the sweep and the API read them', async () => {
    const now = new Date('2026-12-05T10:00:00.000Z');
    const sandbox = await createSandboxTenant(testDb.db, { now, ttlMs: 90 * 60 * 1000 });

    expect(sandbox.expiresAt).toBe(new Date('2026-12-05T11:30:00.000Z').toISOString());
    expect(sandbox.requestQuota).toBe(SANDBOX_REQUEST_QUOTA);

    const [org] = await withTenant(testDb.db, sandbox.tenantId, (tx) =>
      tx
        .select({ settings: schema.organizations.settings })
        .from(schema.organizations)
        .where(eq(schema.organizations.id, sandbox.tenantId)),
    );

    expect(org?.settings).toMatchObject({
      demo: true,
      sandbox: { expiresAt: sandbox.expiresAt, requestQuota: SANDBOX_REQUEST_QUOTA },
    });
  });

  it('creates a separate tenant per visitor', async () => {
    const first = await createSandboxTenant(testDb.db);
    const second = await createSandboxTenant(testDb.db);

    expect(first.tenantId).not.toBe(second.tenantId);
    expect(first.organizationSlug).not.toBe(second.organizationSlug);
    expect(first.email).not.toBe(second.email);
    // Same address for two visitors would break the single-membership rule and
    // leave one of them unable to sign in.
    expect(first.password).not.toBe(second.password);
  });
});

describe('sandbox expiry', () => {
  it('lists a tenant only after its expiry, and the purge removes it', async () => {
    const now = new Date('2026-12-05T10:00:00.000Z');
    const sandbox = await createSandboxTenant(testDb.db, { now, ttlMs: SANDBOX_TTL_MS });

    const before = await listExpiredSandboxOrganizationIds(testDb.db, now);
    expect(before).not.toContain(sandbox.tenantId);

    const afterExpiry = new Date(now.getTime() + SANDBOX_TTL_MS + 1);
    const expired = await listExpiredSandboxOrganizationIds(testDb.db, afterExpiry);
    expect(expired).toContain(sandbox.tenantId);

    const purged = await purgeOrganizations(testDb.db, [sandbox.tenantId]);
    expect(purged).toEqual([sandbox.tenantId]);

    const remaining = await listExpiredSandboxOrganizationIds(testDb.db, afterExpiry);
    expect(remaining).not.toContain(sandbox.tenantId);

    // The rows cascade, so the tenant is gone rather than soft-deleted.
    const [row] = await testDb.db
      .select({ id: schema.organizations.id })
      .from(schema.organizations)
      .where(eq(schema.organizations.id, sandbox.tenantId));
    expect(row).toBeUndefined();
  });

  it('never treats a demo tenant or a tenant without the setting as expired', async () => {
    const tenantId = crypto.randomUUID();
    const now = new Date('2026-12-05T10:00:00.000Z');

    await withTenant(testDb.db, tenantId, async (tx) => {
      await tx.insert(schema.organizations).values({
        id: tenantId,
        name: 'Demo without a sandbox',
        slug: `plain-${tenantId.slice(0, 8)}`,
        settings: { demo: true },
      });
    });

    const expired = await listExpiredSandboxOrganizationIds(testDb.db, now);
    expect(expired).not.toContain(tenantId);
  });
});
