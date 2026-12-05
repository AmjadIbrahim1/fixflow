import { verify } from '@node-rs/argon2';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { startTestDatabase, type TestDatabase } from '../../test/helpers/database.js';
import * as schema from '../schema/index.js';
import { withTenant } from '../tenant.js';

import {
  SECOND_ORGANIZATION_ACCOUNTS,
  SECOND_TENANT_ID,
  secondOrganizationSummary,
} from './second-organization.js';

import { DEMO_ACCOUNTS, DEMO_PASSWORD, DEMO_TENANT_ID, demoSummary, seedDemo } from './index.js';

/**
 * The demo seed (P13-T6).
 *
 * The plan's verify command is "`pnpm db:seed` twice → same row counts", and
 * that is exactly what the first two cases assert — on a real PostgreSQL, with
 * the real policies, not on a mock. The rest of the file checks the properties a
 * reviewer would otherwise have to confirm by clicking around the demo: the
 * password in the table really verifies, the roles really carry the documented
 * grants, the SLA clock really applies the multiplier, and the request counter
 * really sits past the seeded codes so the next request a visitor creates does
 * not collide with `REQ-000001`.
 */
let testDb: TestDatabase;

beforeAll(async () => {
  testDb = await startTestDatabase();
}, 180_000);

afterAll(async () => {
  await testDb.close();
});

describe('seedDemo', () => {
  it('creates the demo tenant with the documented shape', async () => {
    const summary = await seedDemo(testDb.db);

    expect(summary.created).toBe(true);
    expect(summary).toMatchObject({
      tenantId: DEMO_TENANT_ID,
      organizationSlug: 'nile-facilities',
      organizations: 2,
      accounts: DEMO_ACCOUNTS.length,
      memberships: DEMO_ACCOUNTS.length,
      roles: 6,
      categories: 5,
      properties: 1,
      buildings: 1,
      units: 3,
      requests: 5,
      workOrders: 3,
      vendors: 1,
      quotes: 1,
      invoices: 1,
      slaPolicies: 1,
    });
  });

  it('is idempotent: a second run changes nothing', async () => {
    const before = await demoSummary(testDb.db);
    const second = await seedDemo(testDb.db);

    expect(second.created).toBe(false);
    expect(second).toEqual({ ...before, created: false });
  });

  it('stores a hash that the printed password verifies against', async () => {
    const [user] = await testDb.db
      .select({ hash: schema.users.passwordHash })
      .from(schema.users)
      .where(eq(schema.users.id, DEMO_ACCOUNTS[0].id));

    expect(user).toBeDefined();
    // The whole point of a demo password: it must open the account it is printed
    // beside, and a hash written with different parameters would not.
    await expect(verify(user?.hash ?? '', DEMO_PASSWORD)).resolves.toBe(true);
    await expect(verify(user?.hash ?? '', 'not-the-password')).resolves.toBe(false);
  });

  it('gives org_admin every permission and the technician only work-order rights', async () => {
    const grants = await withTenant(testDb.db, DEMO_TENANT_ID, async (tx) =>
      tx
        .select({
          systemKey: schema.roles.systemKey,
          permission: schema.rolePermissions.permissionKey,
        })
        .from(schema.rolePermissions)
        .innerJoin(schema.roles, eq(schema.roles.id, schema.rolePermissions.roleId))
        .where(eq(schema.rolePermissions.tenantId, DEMO_TENANT_ID)),
    );

    const admin = grants.filter((row) => row.systemKey === 'org_admin');
    const technician = grants.filter((row) => row.systemKey === 'technician');
    const vendor = grants.filter((row) => row.systemKey === 'vendor');

    expect(admin.length).toBe(21);
    expect(technician.map((row) => row.permission).sort()).toEqual([
      'request.view_own',
      'workorder.log',
      'workorder.update_status',
    ]);
    // A vendor who could read the roster would be an escalation, so this role
    // ships empty and the seed must not "helpfully" grant it anything.
    expect(vendor).toEqual([]);
  });

  it('applies the priority multiplier to the SLA clock', async () => {
    const instances = await withTenant(testDb.db, DEMO_TENANT_ID, async (tx) =>
      tx
        .select({
          requestId: schema.slaInstances.requestId,
          multiplier: schema.slaInstances.priorityMultiplier,
          startedAt: schema.slaInstances.startedAt,
          resolutionDueAt: schema.slaInstances.resolutionDueAt,
        })
        .from(schema.slaInstances)
        .where(eq(schema.slaInstances.tenantId, DEMO_TENANT_ID)),
    );

    expect(instances).toHaveLength(3);

    for (const instance of instances) {
      const expectedMinutes = 480 * Number(instance.multiplier);
      const actualMinutes =
        (instance.resolutionDueAt.getTime() - instance.startedAt.getTime()) / 60_000;

      expect(actualMinutes).toBe(expectedMinutes);
    }
  });

  it('leaves the request counter past the seeded codes', async () => {
    const requests = await withTenant(testDb.db, DEMO_TENANT_ID, async (tx) =>
      tx
        .select({ code: schema.maintenanceRequests.code })
        .from(schema.maintenanceRequests)
        .where(eq(schema.maintenanceRequests.tenantId, DEMO_TENANT_ID))
        .orderBy(schema.maintenanceRequests.code),
    );

    expect(requests.map((row) => row.code)).toEqual([
      'REQ-000001',
      'REQ-000002',
      'REQ-000003',
      'REQ-000004',
      'REQ-000005',
    ]);

    const [counter] = await withTenant(testDb.db, DEMO_TENANT_ID, async (tx) =>
      tx
        .select({ lastValue: schema.requestCounters.lastValue })
        .from(schema.requestCounters)
        .where(eq(schema.requestCounters.tenantId, DEMO_TENANT_ID)),
    );

    // A visitor's first request must be REQ-000006, not a duplicate of a seeded
    // one. The allocator already advanced the counter while seeding.
    expect(counter?.lastValue).toBe(5);
  });

  it('gives the resident a unit and leaves the technician without one', async () => {
    const members = await withTenant(testDb.db, DEMO_TENANT_ID, async (tx) =>
      tx
        .select({
          userId: schema.organizationMembers.userId,
          status: schema.organizationMembers.status,
        })
        .from(schema.organizationMembers)
        .where(eq(schema.organizationMembers.tenantId, DEMO_TENANT_ID)),
    );

    const links = await withTenant(testDb.db, DEMO_TENANT_ID, async (tx) =>
      tx
        .select({ relation: schema.unitMembers.relation })
        .from(schema.unitMembers)
        .where(eq(schema.unitMembers.tenantId, DEMO_TENANT_ID)),
    );

    expect(links).toHaveLength(1);
    expect(links[0]?.relation).toBe('owner');
    expect(members.filter((row) => row.status === 'pending')).toHaveLength(1);
  });

  it('creates a second organization with its own resident and request', async () => {
    const second = await secondOrganizationSummary(testDb.db);

    expect(second).toMatchObject({
      tenantId: SECOND_TENANT_ID,
      organizationSlug: 'maadi-gardens',
      accounts: SECOND_ORGANIZATION_ACCOUNTS.length,
      requests: 1,
    });

    /**
     * The two tenants hold different rows.
     *
     * This is a data assertion, not the isolation proof: the test container's
     * connection is a superuser, which bypasses RLS, so "tenant A cannot read
     * tenant B" is asserted in the dedicated RLS suite against the runtime role.
     * What the seed has to get right is that two separate workspaces exist.
     */
    const firstTenantRequestCodes = await withTenant(testDb.db, DEMO_TENANT_ID, async (tx) =>
      tx
        .select({ code: schema.maintenanceRequests.code })
        .from(schema.maintenanceRequests)
        .where(eq(schema.maintenanceRequests.tenantId, DEMO_TENANT_ID))
        .orderBy(schema.maintenanceRequests.code),
    );
    const secondTenantRequestCodes = await withTenant(testDb.db, SECOND_TENANT_ID, async (tx) =>
      tx
        .select({ code: schema.maintenanceRequests.code })
        .from(schema.maintenanceRequests)
        .where(eq(schema.maintenanceRequests.tenantId, SECOND_TENANT_ID)),
    );

    expect(firstTenantRequestCodes).toHaveLength(5);
    // Its own counter starts at one: a second tenant must not inherit the first's
    // numbering, which is per tenant by design.
    expect(secondTenantRequestCodes.map((row) => row.code)).toEqual(['REQ-000001']);
  });
});
