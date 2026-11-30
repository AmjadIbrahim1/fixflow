import {
  activityEvents,
  maintenanceRequests,
  slaInstances,
  slaPolicies,
  workOrderAssignments,
  workOrders,
} from '@fixflow/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp } from '../../../test/helpers/app.js';
import { startTestDatabase, type TestDatabase } from '../../../test/helpers/database.js';
import { FakeRedis } from '../../../test/helpers/fake-redis.js';
import { createTenantFlow } from '../../../test/helpers/tenant-flow.js';
import { InMemoryEmailQueue } from '../../lib/email-queue.js';
import { RateLimiter } from '../../lib/rate-limiter.js';
import { TenantCache } from '../../lib/tenant-cache.js';
import { AuthService } from '../auth/service.js';
import { SessionCookie } from '../auth/session-cookie.js';
import { SessionStore } from '../auth/session-store.js';
import { CategoryService } from '../categories/service.js';
import { ActivityService } from '../maintenance/activity.js';
import { CommentService } from '../maintenance/comments.js';
import { MaintenanceService } from '../maintenance/service.js';
import { MembershipService } from '../memberships/service.js';
import { NotificationService } from '../notifications/service.js';
import { OrganizationService } from '../organizations/service.js';
import { PropertyService } from '../properties/service.js';
import { WorkOrderService } from '../work-orders/service.js';

import { DashboardService } from './dashboard.js';

/**
 * The dashboard against real PostgreSQL and the real HTTP stack (P9-T1).
 *
 * The plan's three assertions live here: counts match seeded fixtures exactly, the
 * cache invalidates after a status change, and another tenant never appears. The
 * seed is deliberately awkward — paused clocks, a completed clock, a cancelled
 * request, a completed order — because those are the rows a careless aggregate
 * counts when it should not.
 */
const APP_ORIGIN = 'https://app.fixflow.test';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

describe('dashboard', () => {
  let tdb: TestDatabase;
  let emailQueue: InMemoryEmailQueue;
  let app: ReturnType<typeof createTestApp>;
  let flow: ReturnType<typeof createTenantFlow>;
  let cache: TenantCache;
  let cacheRedis: FakeRedis;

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

    cacheRedis = new FakeRedis();
    cache = new TenantCache(cacheRedis, { ttlSeconds: 60 });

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
        maintenance: new MaintenanceService({
          db: tdb.db,
          createLimiter: new RateLimiter(new FakeRedis(), {
            name: 'request.create',
            limit: 100,
            windowMs: 60_000,
          }),
          dashboardCache: cache,
        }),
        workOrders: new WorkOrderService({ db: tdb.db, dashboardCache: cache }),
        notifications: new NotificationService({ db: tdb.db }),
        reports: new DashboardService({ db: tdb.db, cache }),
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

  type Agent = Parameters<typeof flow.getMembershipId>[0];

  async function tenant(suffix: string) {
    const admin = await flow.signIn(`admin-${suffix}@example.test`);
    const organizationId = await flow.createTenant(admin, `dash-${suffix}`);
    const property = await admin
      .post(`/api/v1/organizations/${organizationId}/properties`)
      .send({ name: 'Dashboard Tower', code: 'DT-1' });
    const building = await admin
      .post(`/api/v1/organizations/${organizationId}/properties/${property.body.id}/buildings`)
      .send({ name: 'Block A' });
    const unit = await admin
      .post(`/api/v1/organizations/${organizationId}/buildings/${building.body.id}/units`)
      .send({ label: 'A-1' });
    const resident = await flow.addResident(
      admin,
      organizationId,
      `resident-${suffix}@example.test`,
    );
    const adminMembershipId = await flow.getMembershipId(admin);

    return {
      admin,
      organizationId,
      resident,
      propertyId: property.body.id as string,
      unitId: unit.body.id as string,
      adminMembershipId,
    };
  }

  async function fileRequest(
    f: Awaited<ReturnType<typeof tenant>>,
    title: string,
  ): Promise<{ requestId: string; version: number }> {
    const created = await f.resident.agent
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
      .send({
        propertyId: f.propertyId,
        unitId: f.unitId,
        title,
        description: 'Something is broken.',
      });
    expect(created.status).toBe(201);
    return {
      requestId: created.body.request.id as string,
      version: created.body.request.version as number,
    };
  }

  async function setRequest(
    requestId: string,
    values: Partial<typeof maintenanceRequests.$inferInsert>,
  ): Promise<void> {
    await tdb.db
      .update(maintenanceRequests)
      .set(values)
      .where(eq(maintenanceRequests.id, requestId));
  }

  async function addOrder(
    organizationId: string,
    requestId: string,
    values: Partial<typeof workOrders.$inferInsert> = {},
  ): Promise<string> {
    const [row] = await tdb.db
      .insert(workOrders)
      .values({ tenantId: organizationId, requestId, title: 'Job', ...values })
      .returning({ id: workOrders.id });
    if (!row) throw new Error('addOrder: insert returned no row');
    return row.id;
  }

  async function addClock(
    organizationId: string,
    requestId: string,
    policyId: string,
    values: Partial<typeof slaInstances.$inferInsert> = {},
  ): Promise<void> {
    await tdb.db.insert(slaInstances).values({
      tenantId: organizationId,
      requestId,
      policyId,
      policyVersion: 1,
      responseDueAt: new Date(Date.now() - 5 * HOUR),
      resolutionDueAt: new Date(Date.now() - 4 * HOUR),
      nextCheckAt: new Date(Date.now() + HOUR),
      ...values,
    });
  }

  async function dashboard(agent: Agent, organizationId: string) {
    return agent.get(`/api/v1/organizations/${organizationId}/dashboard`);
  }

  it('serves a cached snapshot and invalidates it on the next write', async () => {
    const f = await tenant('cache');
    const first = await fileRequest(f, 'Cache one');
    await fileRequest(f, 'Cache two');

    const primed = await dashboard(f.admin, f.organizationId);
    expect(primed.status).toBe(200);
    expect(primed.body.openTotal).toBe(2);
    expect(
      [...cacheRedis.strings.keys()].some((key) =>
        key.startsWith(`cache:${f.organizationId}:dashboard:`),
      ),
    ).toBe(true);

    // A row written behind the service's back must not appear yet: the snapshot is
    // what makes a dashboard cheap, and this proves it is actually being served.
    await tdb.db.insert(maintenanceRequests).values({
      tenantId: f.organizationId,
      code: 'REQ-RAW-1',
      propertyId: f.propertyId,
      requesterMemberId: f.resident.membershipId,
      title: 'Raw insert',
      description: 'Bypasses every invalidation hook.',
      status: 'pending',
    });

    const cached = await dashboard(f.admin, f.organizationId);
    expect(cached.body.generatedAt).toBe(primed.body.generatedAt);
    expect(cached.body.openTotal).toBe(2);

    // A real transition goes through the service, which bumps the generation.
    const moved = await f.admin
      .post(
        `/api/v1/organizations/${f.organizationId}/maintenance-requests/${first.requestId}/status`,
      )
      .send({ status: 'assigned', version: first.version });
    expect(moved.status).toBe(200);

    const fresh = await dashboard(f.admin, f.organizationId);
    expect(fresh.body.generatedAt).not.toBe(primed.body.generatedAt);
    // Three open requests now: the raw one and "cache two" still pending, plus the
    // one that just moved to assigned.
    expect(fresh.body.openTotal).toBe(3);
    expect(fresh.body.openByStatus).toEqual({
      pending: 2,
      assigned: 1,
      in_progress: 0,
      waiting_parts: 0,
    });
  });

  it('reports the seeded counts exactly, and never another tenant’s rows', async () => {
    const a = await tenant('alpha');

    await fileRequest(a, 'Pending leak');
    const assigned = await fileRequest(a, 'Assigned fan');
    const progressing = await fileRequest(a, 'Critical boiler');
    const waiting = await fileRequest(a, 'Waiting for parts');
    const resolvedToday = await fileRequest(a, 'Fixed today');
    const resolvedLongAgo = await fileRequest(a, 'Fixed last week');
    const cancelled = await fileRequest(a, 'Withdrawn');

    // The policy lands *after* the requests: `create` starts a clock for every new
    // request once a policy exists, and this fixture wants to choose which clocks
    // are late rather than have one per request.
    const [policy] = await tdb.db
      .insert(slaPolicies)
      .values({
        tenantId: a.organizationId,
        name: 'Standard',
        responseMinutes: 60,
        resolutionMinutes: 240,
      })
      .returning({ id: slaPolicies.id });
    if (!policy) throw new Error('fixture: policy insert returned no row');

    await setRequest(assigned.requestId, { status: 'assigned', priority: 'high' });
    await setRequest(progressing.requestId, { status: 'in_progress', priority: 'critical' });
    await setRequest(waiting.requestId, { status: 'waiting_parts', priority: 'low' });
    await setRequest(resolvedToday.requestId, { status: 'resolved', resolvedAt: new Date() });
    await setRequest(resolvedLongAgo.requestId, {
      status: 'resolved',
      resolvedAt: new Date(Date.now() - 10 * DAY),
    });
    await setRequest(cancelled.requestId, { status: 'cancelled', cancelledReason: 'duplicate' });

    const liveOrder = await addOrder(a.organizationId, progressing.requestId);
    await tdb.db.insert(workOrderAssignments).values({
      tenantId: a.organizationId,
      workOrderId: liveOrder,
      memberId: a.adminMembershipId,
      role: 'lead',
    });
    // Nobody on this one: the dispatcher's queue needs it counted.
    await addOrder(a.organizationId, assigned.requestId);
    // Settled work is not load and not unassigned work.
    await addOrder(a.organizationId, resolvedToday.requestId, {
      status: 'completed',
      completedAt: new Date(),
    });

    // Two genuinely late clocks: an unanswered response, and a missed resolution.
    await addClock(a.organizationId, assigned.requestId, policy.id);
    await addClock(a.organizationId, waiting.requestId, policy.id);
    // A clock that spent twenty hours paused is not late for the same deadline.
    await addClock(a.organizationId, progressing.requestId, policy.id, {
      pausedAt: new Date(),
      pausedTotalSeconds: 20 * 3_600,
    });
    // Finished and withdrawn clocks are not late either.
    await addClock(a.organizationId, resolvedToday.requestId, policy.id, {
      completedAt: new Date(),
    });
    await addClock(a.organizationId, cancelled.requestId, policy.id);

    // The append-only timeline is the trend's source: one resolution today, one ten
    // days ago. `resolved_at` alone would lose the first once the request is closed.
    await tdb.db.insert(activityEvents).values([
      {
        tenantId: a.organizationId,
        requestId: resolvedToday.requestId,
        type: 'status_changed',
        data: { from: 'in_progress', to: 'resolved' },
        createdAt: new Date(Date.now() - HOUR),
      },
      {
        tenantId: a.organizationId,
        requestId: resolvedLongAgo.requestId,
        type: 'status_changed',
        data: { from: 'in_progress', to: 'resolved' },
        createdAt: new Date(Date.now() - 10 * DAY),
      },
    ]);

    const response = await dashboard(a.admin, a.organizationId);
    expect(response.status).toBe(200);
    const metrics = response.body;

    expect(metrics.openByStatus).toEqual({
      pending: 1,
      assigned: 1,
      in_progress: 1,
      waiting_parts: 1,
    });
    expect(metrics.openTotal).toBe(4);
    expect(metrics.criticalOpen).toBe(1);
    expect(metrics.overdueSla).toBe(2);
    expect(metrics.unassignedWorkOrders).toBe(1);
    expect(metrics.workload).toEqual([
      {
        memberId: a.adminMembershipId,
        name: 'User admin-alpha@example.test',
        openOrders: 1,
      },
    ]);
    expect(metrics.resolvedLast7Days).toBe(1);
    expect(metrics.resolvedLast30Days).toBe(2);
    expect(metrics.resolutionTrend).toHaveLength(30);
    expect(
      (metrics.resolutionTrend as Array<{ count: number }>).reduce(
        (sum, point) => sum + point.count,
        0,
      ),
    ).toBe(2);

    // A second tenant with its own rows changes nothing about the first.
    const b = await tenant('beta');
    await fileRequest(b, 'Beta issue one');
    await fileRequest(b, 'Beta issue two');
    const betaUnassigned = await fileRequest(b, 'Beta unassigned');
    await addOrder(b.organizationId, betaUnassigned.requestId);

    const aAgain = await dashboard(a.admin, a.organizationId);
    expect(aAgain.body.openByStatus).toEqual(metrics.openByStatus);
    expect(aAgain.body.overdueSla).toBe(2);
    expect(aAgain.body.unassignedWorkOrders).toBe(1);

    const bResponse = await dashboard(b.admin, b.organizationId);
    expect(bResponse.body.openByStatus).toEqual({
      pending: 3,
      assigned: 0,
      in_progress: 0,
      waiting_parts: 0,
    });
    expect(bResponse.body.openTotal).toBe(3);
    expect(bResponse.body.overdueSla).toBe(0);
    expect(bResponse.body.workload).toEqual([]);
    expect(bResponse.body.resolvedLast30Days).toBe(0);
    expect(bResponse.body.resolutionTrend).toHaveLength(30);

    // The dashboard is operations data: a resident is refused.
    const refused = await dashboard(a.resident.agent, a.organizationId);
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('FORBIDDEN');
  });

  it('answers an empty tenant with zeros and a zero-filled trend', async () => {
    const f = await tenant('empty');

    const response = await dashboard(f.admin, f.organizationId);
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      openByStatus: { pending: 0, assigned: 0, in_progress: 0, waiting_parts: 0 },
      openTotal: 0,
      overdueSla: 0,
      criticalOpen: 0,
      unassignedWorkOrders: 0,
      workload: [],
      resolvedLast7Days: 0,
      resolvedLast30Days: 0,
    });
    // Thirty points even with nothing to report: the UI must be able to draw an
    // axis without inventing buckets client-side.
    expect(response.body.resolutionTrend).toHaveLength(30);
    expect(
      (response.body.resolutionTrend as Array<{ count: number }>).every(
        (point) => point.count === 0,
      ),
    ).toBe(true);
  });

  it('keeps answering when the cache is unreachable', async () => {
    const f = await tenant('degraded');
    await fileRequest(f, 'Still countable');

    // Reads must survive a cache outage (edge Q79): the database is healthy, so the
    // dashboard computes and answers instead of failing with a 5xx.
    cacheRedis.failWith = new Error('ECONNREFUSED');

    const response = await dashboard(f.admin, f.organizationId);
    expect(response.status).toBe(200);
    expect(response.body.openTotal).toBe(1);
    expect(response.body.openByStatus.pending).toBe(1);
  });
});
