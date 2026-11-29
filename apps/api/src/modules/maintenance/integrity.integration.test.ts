import { maintenanceRequests, users } from '@fixflow/db';
import { uuidv7 } from '@fixflow/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp } from '../../../test/helpers/app.js';
import { startTestDatabase, type TestDatabase } from '../../../test/helpers/database.js';
import { FakeRedis } from '../../../test/helpers/fake-redis.js';
import { createTenantFlow } from '../../../test/helpers/tenant-flow.js';
import { InMemoryEmailQueue } from '../../lib/email-queue.js';
import { RateLimiter } from '../../lib/rate-limiter.js';
import { AssetService } from '../assets/service.js';
import { AuthService } from '../auth/service.js';
import { SessionCookie } from '../auth/session-cookie.js';
import { SessionStore } from '../auth/session-store.js';
import { CategoryService } from '../categories/service.js';
import { MembershipService } from '../memberships/service.js';
import { OrganizationService } from '../organizations/service.js';
import { PropertyService } from '../properties/service.js';

import { ActivityService } from './activity.js';
import { CommentService } from './comments.js';
import { MaintenanceService } from './service.js';

import type { TenantScope } from '../../lib/tenant-scope.js';
import type { PermissionKey } from '@fixflow/shared';

/**
 * Request and asset integrity (the 2026-11-29 full audit).
 *
 * Each case here failed before its fix, and the class of bug is the same one the
 * project keeps re-learning: **a rule that exists in two places drifts**. A
 * manager's `request.close` grant that no code checked, a technician who could read
 * a request's timeline but not the request, a neighbour's request title on an asset
 * page, a `resolved_at` that survived being sent back to In Progress.
 */
const APP_ORIGIN = 'https://app.fixflow.test';

function scopeFor(
  organizationId: string,
  membershipId: string,
  permissions: PermissionKey[],
): TenantScope {
  return { tenantId: organizationId, membershipId, permissions: new Set(permissions) };
}

describe('request and asset integrity', () => {
  let tdb: TestDatabase;
  let emailQueue: InMemoryEmailQueue;
  let app: ReturnType<typeof createTestApp>;
  let flow: ReturnType<typeof createTenantFlow>;
  let maintenance: MaintenanceService;
  let assets: AssetService;

  beforeAll(async () => {
    tdb = await startTestDatabase();
  }, 180_000);

  afterAll(async () => {
    await tdb.close();
  });

  beforeEach(async () => {
    await tdb.truncateAll();
    emailQueue = new InMemoryEmailQueue();
    const sessions = new SessionStore(new FakeRedis(), { ttlSeconds: 3_600 });
    const organizations = new OrganizationService({ db: tdb.db, sessions });
    const memberships = new MembershipService({
      db: tdb.db,
      sessions,
      emailQueue,
      webBaseUrl: APP_ORIGIN,
    });

    maintenance = new MaintenanceService({
      db: tdb.db,
      createLimiter: new RateLimiter(new FakeRedis(), {
        name: 'request.create',
        limit: 50,
        windowMs: 60_000,
      }),
    });
    assets = new AssetService({ db: tdb.db });

    app = createTestApp({
      env: { corsOrigins: [APP_ORIGIN] },
      dependencies: {
        auth: new AuthService({ db: tdb.db, emailQueue, sessions, webBaseUrl: APP_ORIGIN }),
        organizations,
        memberships,
        properties: new PropertyService({ db: tdb.db }),
        categories: new CategoryService({ db: tdb.db }),
        comments: new CommentService({ db: tdb.db }),
        activity: new ActivityService({ db: tdb.db }),
        maintenance,
        assets,
        sessionCookie: new SessionCookie({
          name: 'ff_session',
          secret: 'test-session-secret-at-least-32-characters',
          secure: false,
          maxAgeSeconds: 3_600,
        }),
      },
      enableDocs: false,
    });
    flow = createTenantFlow(app, emailQueue);
  });

  async function tenantWithUnit() {
    const admin = await flow.signIn('integrity-admin@example.test');
    const organizationId = await flow.createTenant(admin, 'integrity-tenant');
    const adminMembershipId = await flow.getMembershipId(admin);

    const property = await admin
      .post(`/api/v1/organizations/${organizationId}/properties`)
      .send({ name: 'Integrity Tower', code: 'IT-1' });
    const building = await admin
      .post(`/api/v1/organizations/${organizationId}/properties/${property.body.id}/buildings`)
      .send({ name: 'Block A' });
    const unit = await admin
      .post(`/api/v1/organizations/${organizationId}/buildings/${building.body.id}/units`)
      .send({ label: 'A-1' });

    const { agent: resident, membershipId: residentMembershipId } = await flow.addResident(
      admin,
      organizationId,
      'integrity-resident@example.test',
    );

    return {
      admin,
      adminMembershipId,
      resident,
      residentMembershipId,
      organizationId,
      propertyId: property.body.id as string,
      unitId: unit.body.id as string,
      buildingId: building.body.id as string,
    };
  }

  /** Walks the legal edges the dispatcher owns: pending → assigned → in progress → resolved. */
  async function walkToResolved(
    manager: TenantScope,
    requestId: string,
    version: number,
  ): Promise<number> {
    let current = version;

    for (const status of ['assigned', 'in_progress', 'resolved'] as const) {
      const moved = await maintenance.setStatus(manager, requestId, { status, version: current });
      current = moved.request.version;
    }

    return current;
  }

  it('refuses to close a request without `request.close`, even with `request.assign`', async () => {
    const f = await tenantWithUnit();
    const created = await f.resident
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
      .send({
        propertyId: f.propertyId,
        unitId: f.unitId,
        title: 'Broken intercom',
        description: 'The intercom at the entrance makes no sound at all.',
      });
    const requestId = created.body.request.id as string;

    // A dispatcher who may move work around but not settle it: the exact custom
    // role the permission catalogue describes, and the one the grant existed for.
    const dispatcher = scopeFor(f.organizationId, f.adminMembershipId, [
      'request.view_all',
      'request.assign',
      'workorder.update_status',
    ]);

    const resolvedVersion = await walkToResolved(
      dispatcher,
      requestId,
      created.body.request.version as number,
    );

    await expect(
      maintenance.setStatus(dispatcher, requestId, {
        status: 'closed',
        version: resolvedVersion,
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 });

    // The same caller, once granted the settlement permission, may close it: the
    // gate is the grant, not a second rule about who a dispatcher is.
    const closer = scopeFor(f.organizationId, f.adminMembershipId, [
      'request.view_all',
      'request.assign',
      'request.close',
    ]);
    const closed = await maintenance.setStatus(closer, requestId, {
      status: 'closed',
      version: resolvedVersion,
    });
    expect(closed.request.status).toBe('closed');
  });

  it('clears `resolved_at` when a resolved request goes back to In Progress', async () => {
    const f = await tenantWithUnit();
    const created = await f.resident
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
      .send({
        propertyId: f.propertyId,
        unitId: f.unitId,
        title: 'Flickering light',
        description: 'The corridor light flickers every evening after sunset.',
      });
    const requestId = created.body.request.id as string;
    const manager = scopeFor(f.organizationId, f.adminMembershipId, [
      'request.view_all',
      'request.assign',
    ]);

    const resolvedVersion = await walkToResolved(
      manager,
      requestId,
      created.body.request.version as number,
    );

    const reopened = await maintenance.setStatus(manager, requestId, {
      status: 'in_progress',
      reason: 'the leak came back',
      version: resolvedVersion,
    });

    expect(reopened.request.status).toBe('in_progress');
    // A resolved timestamp on a request that is in progress again is a claim the
    // row cannot support, and every "was this resolved?" report would believe it.
    const [row] = await tdb.db
      .select({ resolvedAt: maintenanceRequests.resolvedAt })
      .from(maintenanceRequests)
      .where(eq(maintenanceRequests.id, requestId));
    expect(row?.resolvedAt).toBeNull();
  });

  it('lets a technician open the request their work order belongs to', async () => {
    const f = await tenantWithUnit();
    const created = await f.resident
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
      .send({
        propertyId: f.propertyId,
        unitId: f.unitId,
        title: 'Leaking radiator',
        description: 'Water is pooling under the radiator in the living room.',
      });
    const requestId = created.body.request.id as string;

    // The technician role: `workorder.update_status` and `request.view_own` only.
    const technician = scopeFor(f.organizationId, f.residentMembershipId, [
      'workorder.update_status',
      'workorder.log',
      'request.view_own',
    ]);

    // Before the fix this answered 404 while the same caller could read the
    // request's comments, timeline and attachments — visible in one pane only.
    const detail = await maintenance.get(technician, requestId);
    expect(detail.request.id).toBe(requestId);

    // Somebody with no request permission and no assignment still gets 404.
    const stranger = scopeFor(f.organizationId, uuidv7(), []);
    await expect(maintenance.get(stranger, requestId)).rejects.toMatchObject({ status: 404 });
  });

  it('shows a resident only their own requests in an asset history', async () => {
    const f = await tenantWithUnit();

    const asset = await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/assets`)
      .send({ propertyId: f.propertyId, name: 'Boiler', category: 'heating' });
    const assetId = asset.body.id as string;

    const filed = await maintenance.create(
      scopeFor(f.organizationId, f.residentMembershipId, [
        'request.create',
        'request.view_own',
        'request.cancel',
      ]),
      {
        propertyId: f.propertyId,
        unitId: f.unitId,
        assetId,
        title: 'Boiler pressure low',
        description: 'The boiler loses pressure within a day of topping it up.',
      },
    );
    expect(filed.request.assetId).toBe(assetId);

    // A second resident files against the same asset.
    const { membershipId: otherMembershipId } = await flow.addResident(
      f.admin,
      f.organizationId,
      'integrity-resident-2@example.test',
    );
    await maintenance.create(
      scopeFor(f.organizationId, otherMembershipId, [
        'request.create',
        'request.view_own',
        'request.cancel',
      ]),
      {
        propertyId: f.propertyId,
        unitId: f.unitId,
        assetId,
        title: 'Boiler making a knocking noise',
        description: 'A loud knock from the boiler every time the heating starts.',
      },
    );

    const mine = await assets.getAsset(
      scopeFor(f.organizationId, f.residentMembershipId, ['request.create', 'request.view_own']),
      assetId,
    );
    expect(mine.history.map((row) => row.title)).toEqual(['Boiler pressure low']);

    // Staff see the asset's whole past, which is the point of the history.
    const staff = await assets.getAsset(
      scopeFor(f.organizationId, f.adminMembershipId, ['request.view_all', 'asset.manage']),
      assetId,
    );
    expect(staff.history).toHaveLength(2);
  });

  it('keeps a suspended account out, with the same answer as a wrong password', async () => {
    const f = await tenantWithUnit();

    await tdb.db
      .update(users)
      .set({ status: 'suspended' })
      .where(eq(users.email, 'integrity-resident@example.test'));

    const login = await f.resident
      .post('/api/v1/auth/login')
      .send({ email: 'integrity-resident@example.test', password: 'correct horse battery' });

    expect(login.status).toBe(401);
    expect(login.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('rejects a request version that another writer already moved past', async () => {
    const f = await tenantWithUnit();
    const created = await f.resident
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
      .send({
        propertyId: f.propertyId,
        unitId: f.unitId,
        title: 'Door handle loose',
        description: 'The handle on the main door turns without opening it.',
      });
    const requestId = created.body.request?.id as string;
    if (requestId === undefined) {
      throw new Error(`create answered ${created.status}: ${JSON.stringify(created.body)}`);
    }
    const version = created.body.request.version as number;
    const manager = scopeFor(f.organizationId, f.adminMembershipId, [
      'request.view_all',
      'request.assign',
    ]);

    await maintenance.setStatus(manager, requestId, { status: 'assigned', version });

    // The stale version is refused by the compare-and-set, not by a lucky read.
    await expect(
      maintenance.setStatus(manager, requestId, { status: 'in_progress', version }),
    ).rejects.toMatchObject({ code: 'STALE_VERSION', status: 409 });

    const [row] = await tdb.db
      .select({ version: maintenanceRequests.version })
      .from(maintenanceRequests)
      .where(eq(maintenanceRequests.id, requestId));
    expect(row?.version).toBe(version + 1);
  });
});
