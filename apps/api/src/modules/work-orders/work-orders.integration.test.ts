import { memberRoles, notifications, organizationMembers, organizations, roles } from '@fixflow/db';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp } from '../../../test/helpers/app.js';
import { startTestDatabase, type TestDatabase } from '../../../test/helpers/database.js';
import { FakeRedis } from '../../../test/helpers/fake-redis.js';
import { createTenantFlow } from '../../../test/helpers/tenant-flow.js';
import { InMemoryEmailQueue } from '../../lib/email-queue.js';
import { RateLimiter } from '../../lib/rate-limiter.js';
import { AuthService } from '../auth/service.js';
import { SessionCookie } from '../auth/session-cookie.js';
import { SessionStore } from '../auth/session-store.js';
import { CategoryService } from '../categories/service.js';
import { ActivityService } from '../maintenance/activity.js';
import { CommentService } from '../maintenance/comments.js';
import { MaintenanceService } from '../maintenance/service.js';
import { MembershipService } from '../memberships/service.js';
import { OrganizationService } from '../organizations/service.js';
import { PropertyService } from '../properties/service.js';
import { SlaService } from '../sla/service.js';

import { WorkOrderService } from './service.js';

/**
 * Work orders over HTTP (P6-T3).
 *
 * The vertical slice's second half: a manager splits a request into jobs,
 * assigns people, and the technician moves the work while the request's own
 * status follows (P6-T2). The assertions are about the rules that make that
 * safe: only an assignee may work an order, the capacity cap has an explicit
 * override, availability warns rather than blocks, and a stale edit is refused
 * with the version to retry from.
 */
const APP_ORIGIN = 'https://app.fixflow.test';

describe('work orders', () => {
  let tdb: TestDatabase;
  let emailQueue: InMemoryEmailQueue;
  let app: ReturnType<typeof createTestApp>;
  let flow: ReturnType<typeof createTenantFlow>;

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
    const organizationsService = new OrganizationService({ db: tdb.db, sessions });
    const memberships = new MembershipService({
      db: tdb.db,
      sessions,
      emailQueue,
      webBaseUrl: APP_ORIGIN,
    });

    app = createTestApp({
      env: { corsOrigins: [APP_ORIGIN] },
      dependencies: {
        auth: new AuthService({ db: tdb.db, emailQueue, sessions, webBaseUrl: APP_ORIGIN }),
        organizations: organizationsService,
        memberships,
        properties: new PropertyService({ db: tdb.db }),
        categories: new CategoryService({ db: tdb.db }),
        comments: new CommentService({ db: tdb.db }),
        activity: new ActivityService({ db: tdb.db }),
        maintenance: new MaintenanceService({
          db: tdb.db,
          createLimiter: new RateLimiter(new FakeRedis(), {
            name: 'request.create',
            limit: 5,
            windowMs: 60_000,
          }),
        }),
        workOrders: new WorkOrderService({ db: tdb.db }),
        sla: new SlaService({ db: tdb.db }),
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

  /** Swaps a fresh member's default `resident` role for the system `technician` role. */
  async function addTechnician(
    admin: Awaited<ReturnType<typeof flow.signIn>>,
    organizationId: string,
    email: string,
  ) {
    const { agent, membershipId } = await flow.addResident(admin, organizationId, email);

    const [technicianRole] = await tdb.db
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.tenantId, organizationId), eq(roles.systemKey, 'technician')));
    if (!technicianRole) throw new Error('addTechnician: the tenant has no technician role');

    await tdb.db.delete(memberRoles).where(eq(memberRoles.memberId, membershipId));
    await tdb.db
      .insert(memberRoles)
      .values({ tenantId: organizationId, memberId: membershipId, roleId: technicianRole.id });

    return { agent, membershipId };
  }

  /** A tenant with one property, one unit, one request, and two technicians. */
  async function tenantWithRequest() {
    const admin = await flow.signIn('work-admin@example.test');
    const organizationId = await flow.createTenant(admin, 'work-tenant');

    const property = await admin
      .post(`/api/v1/organizations/${organizationId}/properties`)
      .send({ name: 'Work Tower', code: 'WT-1' });
    const building = await admin
      .post(`/api/v1/organizations/${organizationId}/properties/${property.body.id}/buildings`)
      .send({ name: 'Block A' });
    const unit = await admin
      .post(`/api/v1/organizations/${organizationId}/buildings/${building.body.id}/units`)
      .send({ label: 'A-1' });

    const { agent: resident, membershipId: residentMembershipId } = await flow.addResident(
      admin,
      organizationId,
      'work-resident@example.test',
    );

    const created = await resident
      .post(`/api/v1/organizations/${organizationId}/maintenance-requests`)
      .send({
        propertyId: property.body.id,
        unitId: unit.body.id,
        title: 'Water leak under the sink',
        description: 'The pipe under the kitchen sink has been dripping since yesterday.',
      });
    if (created.status !== 201) {
      throw new Error(`tenantWithRequest: request creation answered ${created.status}`);
    }

    const technician = await addTechnician(admin, organizationId, 'work-tech@example.test');
    const otherTechnician = await addTechnician(admin, organizationId, 'work-tech-2@example.test');

    return {
      admin,
      resident,
      residentMembershipId,
      technician,
      otherTechnician,
      organizationId,
      propertyId: property.body.id as string,
      unitId: unit.body.id as string,
      requestId: created.body.request.id as string,
    };
  }

  function createOrder(
    f: Awaited<ReturnType<typeof tenantWithRequest>>,
    body: Record<string, unknown> = {},
  ) {
    return f.admin
      .post(
        `/api/v1/organizations/${f.organizationId}/maintenance-requests/${f.requestId}/work-orders`,
      )
      .send({
        title: 'Replace the valve',
        tasks: ['Shut the water', 'Replace the washer'],
        ...body,
      });
  }

  it('creates work orders and shows each technician only their own', async () => {
    const f = await tenantWithRequest();

    const created = await createOrder(f);
    expect(created.status).toBe(201);
    expect(created.body.workOrder.title).toBe('Replace the valve');
    expect(created.body.workOrder.status).toBe('assigned');
    expect(created.body.workOrder.tasks).toHaveLength(2);

    const orderId = created.body.workOrder.id as string;
    const assigned = await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/work-orders/${orderId}/assign`)
      .send({ memberId: f.technician.membershipId, role: 'lead' });

    expect(assigned.status).toBe(200);
    expect(assigned.body.warnings).toEqual([]);
    expect(assigned.body.workOrder.assignments).toHaveLength(1);
    expect(assigned.body.workOrder.assignments[0].memberId).toBe(f.technician.membershipId);
    expect(assigned.body.workOrder.assignments[0].role).toBe('lead');

    const mine = await f.technician.agent.get(
      `/api/v1/organizations/${f.organizationId}/work-orders?mine=true`,
    );
    expect(mine.status).toBe(200);
    expect(mine.body.data).toHaveLength(1);
    expect(mine.body.data[0].id).toBe(orderId);

    const notMine = await f.otherTechnician.agent.get(
      `/api/v1/organizations/${f.organizationId}/work-orders?mine=true`,
    );
    expect(notMine.body.data).toHaveLength(0);

    const peek = await f.otherTechnician.agent.get(
      `/api/v1/organizations/${f.organizationId}/work-orders/${orderId}`,
    );
    expect(peek.status).toBe(404);
    expect(peek.body.error.code).toBe('NOT_FOUND');
  });

  /**
   * P7-T5 asks for the breach indicator in "request/work-order lists", and P6-T5
   * for an "SLA slot" on the work-order detail. Neither existed: the work-order
   * contract had no `sla` field at all, so a technician's queue could not show
   * which job was about to break a promise — only its own schedule, which is the
   * plan rather than the deadline.
   */
  it("carries the parent request's service level on the order and on its detail", async () => {
    const f = await tenantWithRequest();

    await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/sla/policies`)
      .send({ name: 'Standard', responseMinutes: 60, resolutionMinutes: 240 });

    // A second request, filed *after* the policy exists, so it gets a clock.
    const withClock = await f.resident
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
      .send({
        propertyId: f.propertyId,
        unitId: f.unitId,
        title: 'Leak with a promise',
        description: 'Same pipe, second report.',
      });
    expect(withClock.status).toBe(201);
    expect(withClock.body.request.sla).not.toBeNull();

    const order = await f.admin
      .post(
        `/api/v1/organizations/${f.organizationId}/maintenance-requests/${withClock.body.request.id}/work-orders`,
      )
      .send({ title: 'Fix it' });
    expect(order.status).toBe(201);

    const list = await f.admin.get(
      `/api/v1/organizations/${f.organizationId}/work-orders?mine=false`,
    );
    const row = (list.body.data as Array<{ id: string; sla?: { state: string } | null }>).find(
      (candidate) => candidate.id === order.body.workOrder.id,
    );
    expect(row).toBeDefined();
    // One query for the page, and the value is the request's, not invented here.
    expect(row?.sla?.state).toBe(withClock.body.request.sla.state);

    const detail = await f.admin.get(
      `/api/v1/organizations/${f.organizationId}/work-orders/${order.body.workOrder.id}`,
    );
    expect(detail.status).toBe(200);
    expect(detail.body.request.sla?.state).toBe(withClock.body.request.sla.state);
  });

  it('refuses a stale edit with the version to retry from', async () => {
    const f = await tenantWithRequest();
    const created = await createOrder(f);
    const orderId = created.body.workOrder.id as string;

    const stale = await f.admin
      .patch(`/api/v1/organizations/${f.organizationId}/work-orders/${orderId}`)
      .send({ title: 'Rewritten from an old tab', version: 99 });

    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('STALE_VERSION');
    expect(stale.body.error.details?.[0]?.message).toContain('expected 1');
  });

  it('warns on an unavailable technician and enforces the open-order cap', async () => {
    const f = await tenantWithRequest();
    const first = await createOrder(f);
    const second = await createOrder(f, { title: 'Repaint the ceiling' });
    const firstId = first.body.workOrder.id as string;
    const secondId = second.body.workOrder.id as string;

    await tdb.db
      .update(organizationMembers)
      .set({ availability: 'unavailable' })
      .where(eq(organizationMembers.id, f.technician.membershipId));

    const unavailable = await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/work-orders/${firstId}/assign`)
      .send({ memberId: f.technician.membershipId });
    expect(unavailable.status).toBe(200);
    expect(unavailable.body.warnings).toContain('TECHNICIAN_UNAVAILABLE');

    await tdb.db
      .update(organizationMembers)
      .set({ availability: 'available' })
      .where(eq(organizationMembers.id, f.technician.membershipId));

    // One open order per technician for this tenant.
    await tdb.db
      .update(organizations)
      .set({ settings: { maxOpenWorkOrdersPerTechnician: 1 } })
      .where(eq(organizations.id, f.organizationId));

    const overCap = await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/work-orders/${secondId}/assign`)
      .send({ memberId: f.technician.membershipId });
    expect(overCap.status).toBe(409);
    expect(overCap.body.error.code).toBe('CAPACITY_EXCEEDED');

    const overridden = await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/work-orders/${secondId}/assign`)
      .send({ memberId: f.technician.membershipId, overrideCapacity: true });
    expect(overridden.status).toBe(200);
    expect(overridden.body.workOrder.assignments).toHaveLength(1);
  });

  it('moves the request through the derived status as the technician works', async () => {
    const f = await tenantWithRequest();
    const created = await createOrder(f);
    const orderId = created.body.workOrder.id as string;

    await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/work-orders/${orderId}/assign`)
      .send({ memberId: f.technician.membershipId });

    const started = await f.technician.agent
      .post(`/api/v1/organizations/${f.organizationId}/work-orders/${orderId}/status`)
      .send({ status: 'in_progress' });
    expect(started.status).toBe(200);
    expect(started.body.workOrder.status).toBe('in_progress');
    expect(started.body.workOrder.startedAt).not.toBeNull();
    expect(started.body.request.status).toBe('in_progress');

    const completed = await f.technician.agent
      .post(`/api/v1/organizations/${f.organizationId}/work-orders/${orderId}/status`)
      .send({ status: 'completed' });
    expect(completed.status).toBe(200);
    expect(completed.body.workOrder.status).toBe('completed');
    expect(completed.body.request.status).toBe('resolved');

    // The request detail agrees, and the timeline carries the derivation.
    const detail = await f.admin.get(
      `/api/v1/organizations/${f.organizationId}/maintenance-requests/${f.requestId}`,
    );
    expect(detail.body.request.status).toBe('resolved');

    const timeline = await f.admin.get(
      `/api/v1/organizations/${f.organizationId}/maintenance-requests/${f.requestId}/activity`,
    );
    const types = (timeline.body.data as { type: string }[]).map((event) => event.type);
    expect(types).toContain('work_order_status_changed');
    expect(types).toContain('status_changed');
  });

  it('refuses an unassigned technician and lets a manager unassign', async () => {
    const f = await tenantWithRequest();
    const created = await createOrder(f);
    const orderId = created.body.workOrder.id as string;

    const unassignedAttempt = await f.technician.agent
      .post(`/api/v1/organizations/${f.organizationId}/work-orders/${orderId}/status`)
      .send({ status: 'in_progress' });
    expect(unassignedAttempt.status).toBe(404);

    await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/work-orders/${orderId}/assign`)
      .send({ memberId: f.technician.membershipId });

    const removed = await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/work-orders/${orderId}/unassign`)
      .send({ memberId: f.technician.membershipId });
    expect(removed.status).toBe(200);
    expect(removed.body.workOrder.assignments).toHaveLength(0);

    const mine = await f.technician.agent.get(
      `/api/v1/organizations/${f.organizationId}/work-orders?mine=true`,
    );
    expect(mine.body.data).toHaveLength(0);

    const afterRemoval = await f.technician.agent
      .post(`/api/v1/organizations/${f.organizationId}/work-orders/${orderId}/status`)
      .send({ status: 'in_progress' });
    expect(afterRemoval.status).toBe(404);
  });

  it('keeps the checklist and the work log, and refuses a zero-minute entry', async () => {
    const f = await tenantWithRequest();
    const created = await createOrder(f);
    const orderId = created.body.workOrder.id as string;
    const firstTaskId = created.body.workOrder.tasks[0].id as string;

    await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/work-orders/${orderId}/assign`)
      .send({ memberId: f.technician.membershipId });

    const toggled = await f.technician.agent
      .patch(
        `/api/v1/organizations/${f.organizationId}/work-orders/${orderId}/tasks/${firstTaskId}`,
      )
      .send({ done: true });
    expect(toggled.status).toBe(200);
    const task = (
      toggled.body.workOrder.tasks as { id: string; done: boolean; doneByMemberId: string | null }[]
    ).find((row) => row.id === firstTaskId);
    expect(task?.done).toBe(true);
    expect(task?.doneByMemberId).toBe(f.technician.membershipId);

    const logged = await f.technician.agent
      .post(`/api/v1/organizations/${f.organizationId}/work-orders/${orderId}/logs`)
      .send({ minutes: 45, note: 'Drained the line and replaced the washer.' });
    expect(logged.status).toBe(201);
    expect(logged.body.workOrder.logs).toHaveLength(1);
    expect(logged.body.workOrder.logs[0].minutes).toBe(45);

    const invalid = await f.technician.agent
      .post(`/api/v1/organizations/${f.organizationId}/work-orders/${orderId}/logs`)
      .send({ minutes: 0 });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('auto-assigns to the least-loaded eligible technician, or leaves it unassigned', async () => {
    const f = await tenantWithRequest();

    // Remove the admin and the second technician from the pool so the answer is
    // about eligibility, not about id ordering between three people.
    await tdb.db
      .update(organizationMembers)
      .set({ availability: 'unavailable' })
      .where(eq(organizationMembers.id, f.otherTechnician.membershipId));
    const adminMembershipId = await flow.getMembershipId(f.admin);
    await tdb.db
      .update(organizationMembers)
      .set({ availability: 'unavailable' })
      .where(eq(organizationMembers.id, adminMembershipId));

    const first = await createOrder(f);
    const firstId = first.body.workOrder.id as string;

    const picked = await f.admin.post(
      `/api/v1/organizations/${f.organizationId}/work-orders/${firstId}/auto-assign`,
    );
    expect(picked.status).toBe(200);
    expect(picked.body.assignedTo).toBe(f.technician.membershipId);
    expect(picked.body.workOrder.assignments[0].memberId).toBe(f.technician.membershipId);

    // The technician is told, exactly as a manual assignment tells them — the
    // auto-assign path used to staff the order silently.
    const assignedRows = await tdb.db
      .select()
      .from(notifications)
      .where(eq(notifications.recipientMemberId, f.technician.membershipId));
    expect(assignedRows.filter((row) => row.type === 'work_order_assigned')).toHaveLength(1);

    // Cap 1: the technician now holds one open order, so the next one has nobody.
    await tdb.db
      .update(organizations)
      .set({ settings: { maxOpenWorkOrdersPerTechnician: 1 } })
      .where(eq(organizations.id, f.organizationId));

    const second = await createOrder(f, { title: 'Repaint the ceiling' });
    const secondId = second.body.workOrder.id as string;
    const noOne = await f.admin.post(
      `/api/v1/organizations/${f.organizationId}/work-orders/${secondId}/auto-assign`,
    );

    expect(noOne.status).toBe(200);
    expect(noOne.body.assignedTo).toBeNull();
    expect(noOne.body.workOrder.assignments).toHaveLength(0);

    const unassigned = await f.admin.get(
      `/api/v1/organizations/${f.organizationId}/work-orders?unassigned=true`,
    );
    const ids = (unassigned.body.data as { id: string }[]).map((order) => order.id);
    expect(ids).toEqual([secondId]);
  });

  it('answers 404 for a work order in another tenant', async () => {
    const f = await tenantWithRequest();
    const created = await createOrder(f);
    const orderId = created.body.workOrder.id as string;

    const otherAdmin = await flow.signIn('work-other@example.test');
    const otherOrg = await flow.createTenant(otherAdmin, 'work-other');

    const peek = await otherAdmin.get(`/api/v1/organizations/${otherOrg}/work-orders/${orderId}`);
    expect(peek.status).toBe(404);
  });
});
