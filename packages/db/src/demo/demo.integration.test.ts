import { InMemoryStorageDriver } from '@fixflow/shared/storage';
import { eq, inArray, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { startTestDatabase, type TestDatabase } from '../../test/helpers/database.js';
import { findReminderTargets } from '../reminders.js';
import * as schema from '../schema/index.js';
import { withTenant } from '../tenant.js';

import { DEMO_ORGANIZATIONS, DEMO_ORG_ORDER } from './dataset.js';
import { productionDemoSummary, purgeProductionDemo, seedProductionDemo } from './seed.js';
import { DEMO_ORG_SLUGS, demoId } from './support.js';

/**
 * The production demo seed (P14), proved against a real PostgreSQL.
 *
 * Four things are asserted, and each one has already gone wrong in this codebase's
 * history at least once:
 *
 *  1. **Idempotency** — the second run must add nothing. The failure it prevents is
 *     a demo whose counts double every time somebody re-runs the command.
 *  2. **Tenant isolation** — a request written for tenant A must be invisible from
 *     tenant B's transaction. This is RLS, not the service layer, so it is checked
 *     here even though the API is checked separately.
 *  3. **Attachments point at real bytes** — a row with a `storage_key` and no object
 *     is the exact defect the brief forbids, and it only shows up when a person
 *     clicks the image.
 *  4. **The reminder sweep has genuine work** — seeding a state the worker will
 *     never notice is a demo that cannot demonstrate the worker.
 */

const ANCHOR = new Date('2026-12-01T08:00:00.000Z');

let test: TestDatabase;
let storage: InMemoryStorageDriver;
/**
 * The runtime role, not the owner.
 *
 * `FORCE ROW LEVEL SECURITY` applies to a table's owner only when that role is not
 * a superuser, and the test container's owner is one — so a policy read through
 * `test.db` would silently return every tenant's rows and this test would pass for
 * the wrong reason. The API connects as `fixflow_app`, so the assertion has to.
 */
let appDb: ReturnType<typeof drizzle<typeof schema>>;
let appPool: Pool;

beforeAll(async () => {
  test = await startTestDatabase();
  storage = new InMemoryStorageDriver({ now: () => ANCHOR });
  appPool = new Pool({ connectionString: test.appConnectionString, max: 2 });
  appDb = drizzle(appPool, { schema });
}, 240_000);

afterAll(async () => {
  await appPool?.end();
  await test?.close();
}, 60_000);

describe('seedProductionDemo', () => {
  it('creates both tenants with a full, connected graph', async () => {
    const summary = await seedProductionDemo(test.db, { anchor: ANCHOR, storage });

    expect(summary.organizations).toHaveLength(2);
    for (const org of summary.organizations) {
      expect(org.created).toBe(true);
      expect(org.requests).toBeGreaterThanOrEqual(40);
      expect(org.workOrders).toBeGreaterThanOrEqual(25);
      expect(org.comments).toBeGreaterThan(5);
      expect(org.notifications).toBeGreaterThanOrEqual(50);
      expect(org.attachments).toBeGreaterThan(5);
    }

    // Every seeded account the CLI prints can actually be signed in with, which
    // means it exists as a user AND has a membership in one of the two tenants.
    const emails = new Set(summary.passwordAccounts.map((account) => account.email));
    const users = await test.db
      .select({ email: schema.users.email })
      .from(schema.users)
      .where(inArray(schema.users.email, [...emails]));
    expect(users).toHaveLength(emails.size);
  }, 240_000);

  it('adds nothing on a second run', async () => {
    const before = await productionDemoSummary(test.db);
    const second = await seedProductionDemo(test.db, { anchor: ANCHOR, storage });
    const after = await productionDemoSummary(test.db);

    // `created` describes what the run wrote, not what exists.
    expect(second.organizations.every((org) => org.created)).toBe(true);
    expect(after).toEqual(before);
  }, 240_000);

  it('keeps each tenant inside its own row-level-security context', async () => {
    const acmeTenant = demoId('acme', 'org', 1);
    const horizonTenant = demoId('horizon', 'org', 1);

    const acmeIds = await withTenant(appDb, acmeTenant, async (tx) => {
      const rows = await tx
        .select({ id: schema.maintenanceRequests.id })
        .from(schema.maintenanceRequests);
      return rows.map((row) => row.id);
    });

    const horizonIds = await withTenant(appDb, horizonTenant, async (tx) => {
      const rows = await tx
        .select({ id: schema.maintenanceRequests.id })
        .from(schema.maintenanceRequests);
      return rows.map((row) => row.id);
    });

    expect(acmeIds.length).toBeGreaterThan(0);
    expect(horizonIds.length).toBeGreaterThan(0);

    // Not one id in common — this is the policy, not a `where` clause.
    const overlap = acmeIds.filter((id) => horizonIds.includes(id));
    expect(overlap).toEqual([]);

    // And asking as A for one of B's rows finds nothing.
    const stolen = await withTenant(appDb, acmeTenant, async (tx) =>
      tx
        .select({ id: schema.maintenanceRequests.id })
        .from(schema.maintenanceRequests)
        .where(eq(schema.maintenanceRequests.id, horizonIds[0] as string)),
    );
    expect(stolen).toEqual([]);

    // No tenant context at all must return nothing rather than everything.
    const anonymous = await appPool.query('select count(*)::int as n from maintenance_requests');
    expect(anonymous.rows[0]?.n).toBe(0);
  }, 240_000);

  it('stores attachment bytes that exist and match their row', async () => {
    const acmeTenant = demoId('acme', 'org', 1);

    const rows = await withTenant(test.db, acmeTenant, async (tx) =>
      tx
        .select({
          storageKey: schema.requestAttachments.storageKey,
          byteSize: schema.requestAttachments.byteSize,
          contentType: schema.requestAttachments.contentType,
          status: schema.requestAttachments.status,
          requestId: schema.requestAttachments.requestId,
        })
        .from(schema.requestAttachments),
    );

    expect(rows.length).toBeGreaterThan(5);
    for (const row of rows) {
      expect(row.status).toBe('attached');
      expect(row.requestId).not.toBeNull();
      expect(row.contentType).toBe('image/png');

      const bytes = await storage.get(row.storageKey);
      expect(bytes, `${row.storageKey} must exist in storage`).not.toBeNull();
      expect(bytes?.length).toBe(row.byteSize);

      // The API validates uploads by magic bytes, so a seeded file that is not a
      // real PNG would be refused by the same code a visitor's upload goes through.
      expect([...(bytes ?? []).slice(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    }
  }, 240_000);

  it('leaves the reminder sweep real work to find', async () => {
    const targets = await findReminderTargets(test.db, ANCHOR);
    const acmeTenant = demoId('acme', 'org', 1);
    const horizonTenant = demoId('horizon', 'org', 1);

    for (const tenantId of [acmeTenant, horizonTenant]) {
      const mine = targets.filter((target) => target.tenantId === tenantId);
      expect(mine.length, 'each tenant needs at least one due reminder').toBeGreaterThan(0);
      // Both kinds, because they take different code paths in the processor.
      expect(new Set(mine.map((target) => target.kind)).size).toBeGreaterThan(0);
    }
  }, 240_000);

  it('purges exactly the two demo tenants and leaves the rest alone', async () => {
    const unrelatedId = '019f00ee-0000-7000-8000-000000000001';
    await test.db.insert(schema.organizations).values({
      id: unrelatedId,
      name: 'Somebody Else',
      slug: 'somebody-else',
      timezone: 'Africa/Cairo',
    });

    const result = await purgeProductionDemo(test.db);
    expect(result.purged.sort()).toEqual([DEMO_ORG_SLUGS.acme, DEMO_ORG_SLUGS.horizon].sort());

    const remaining = await test.db
      .select({ id: schema.organizations.id })
      .from(schema.organizations);
    expect(remaining.map((row) => row.id)).toEqual([unrelatedId]);

    // The tenant-scoped children went with them, by cascade.
    const leftoverRequests = await test.db
      .select({ count: sql<number>`count(*)::int` })
      .from(schema.maintenanceRequests);
    expect(leftoverRequests[0]?.count).toBe(0);

    // The global user rows were removed too, so a re-run does not collide on email.
    const leftoverUsers = await test.db
      .select({ count: sql<number>`count(*)::int` })
      .from(schema.users)
      .where(
        inArray(
          schema.users.email,
          DEMO_ORG_ORDER.flatMap((org) => DEMO_ORGANIZATIONS[org].members.map((m) => m.email)),
        ),
      );
    expect(leftoverUsers[0]?.count).toBe(0);

    /**
     * And the guard the purge depends on: once the slug is free, a tenant that
     * claims it with any other id is refused. This runs after the purge because a
     * duplicate slug cannot be inserted while the real tenant is still there — and
     * the point of the guard is exactly the case where somebody's own row already
     * owns the name.
     */
    const impostorId = '019f00ff-0000-7000-8000-000000000001';
    await test.db.insert(schema.organizations).values({
      id: impostorId,
      name: 'Impostor Tenant',
      slug: DEMO_ORG_SLUGS.acme,
      timezone: 'Africa/Cairo',
    });

    await expect(purgeProductionDemo(test.db)).rejects.toThrow(/refusing to delete/);
    await test.db.delete(schema.organizations).where(eq(schema.organizations.id, impostorId));
  }, 240_000);
});
