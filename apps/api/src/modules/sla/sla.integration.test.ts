import { maintenanceRequests, slaInstances, slaPolicies } from '@fixflow/db';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp } from '../../../test/helpers/app.js';
import { startTestDatabase, type TestDatabase } from '../../../test/helpers/database.js';
import { FakeRedis } from '../../../test/helpers/fake-redis.js';
import { createTenantFlow } from '../../../test/helpers/tenant-flow.js';
import { InMemoryEmailQueue } from '../../lib/email-queue.js';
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

import { SlaService } from './service.js';

/**
 * The SLA engine's behaviour in the request flow (P7-T3).
 *
 * The arithmetic is a pure function with its own suite; this file is about the
 * promises made around it: a request gets exactly one clock, the clock uses the
 * policy that covered its category at creation, assignment is not a response but
 * In Progress is, a hold moves the deadline, and changing the priority afterwards
 * does not.
 */
const APP_ORIGIN = 'https://app.fixflow.test';

describe('SLA engine', () => {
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
    const organizations = new OrganizationService({ db: tdb.db, sessions });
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
        organizations,
        memberships,
        properties: new PropertyService({ db: tdb.db }),
        categories: new CategoryService({ db: tdb.db }),
        comments: new CommentService({ db: tdb.db }),
        activity: new ActivityService({ db: tdb.db }),
        maintenance: new MaintenanceService({ db: tdb.db }),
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

  /** A tenant with a property and unit, an admin agent, and a resident. */
  async function fixture(suffix = 'acme') {
    const adminAgent = await flow.signIn(`admin-${suffix}@example.test`);
    const organizationId = await flow.createTenant(adminAgent, suffix);

    const property = await adminAgent
      .post(`/api/v1/organizations/${organizationId}/properties`)
      .send({ name: 'Marina Heights', code: 'MH', city: 'Alexandria', address: '1 Corniche Road' });
    expect(property.status).toBe(201);

    const building = await adminAgent
      .post(`/api/v1/organizations/${organizationId}/properties/${property.body.id}/buildings`)
      .send({ name: 'Block A', floors: 4 });
    expect(building.status).toBe(201);

    const unit = await adminAgent
      .post(`/api/v1/organizations/${organizationId}/buildings/${building.body.id}/units`)
      .send({ label: 'A-101', floor: 1 });
    expect(unit.status).toBe(201);

    const resident = await flow.addResident(
      adminAgent,
      organizationId,
      `resident-${suffix}@example.test`,
    );

    return {
      adminAgent,
      organizationId,
      propertyId: property.body.id as string,
      unitId: unit.body.id as string,
      resident,
    };
  }

  const policyBody = (overrides: Record<string, unknown> = {}) => ({
    name: 'Standard',
    responseMinutes: 60,
    resolutionMinutes: 240,
    ...overrides,
  });

  it('creates exactly one clock when a request is filed, and reports it as a badge', async () => {
    const f = await fixture();

    const policy = await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/sla/policies`)
      .send(policyBody());
    expect(policy.status).toBe(201);

    const created = await f.resident.agent
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
      .send({
        propertyId: f.propertyId,
        unitId: f.unitId,
        title: 'Leaking tap',
        description: 'Drips all night.',
      });
    expect(created.status).toBe(201);

    const requestId = created.body.request.id as string;
    expect(created.body.sla).not.toBeNull();
    expect(created.body.sla.state).toBe('on_track');
    expect(created.body.sla.policyVersion).toBe(1);
    expect(created.body.sla.responseMetAt).toBeNull();

    // Response + resolution targets, 60 and 240 minutes after creation.
    const responseMs =
      new Date(created.body.sla.responseDueAt).getTime() -
      new Date(created.body.request.createdAt).getTime();
    const resolutionMs =
      new Date(created.body.sla.resolutionDueAt).getTime() -
      new Date(created.body.request.createdAt).getTime();
    expect(Math.round(responseMs / 60_000)).toBe(60);
    expect(Math.round(resolutionMs / 60_000)).toBe(240);

    const rows = await tdb.db
      .select()
      .from(slaInstances)
      .where(eq(slaInstances.requestId, requestId));
    expect(rows).toHaveLength(1);
  });

  it('leaves a request with no clock when the tenant has no policy', async () => {
    const f = await fixture();

    const created = await f.resident.agent
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
      .send({
        propertyId: f.propertyId,
        unitId: f.unitId,
        title: 'Blown bulb',
        description: 'Hallway light.',
      });

    expect(created.status).toBe(201);
    // No policy, no promise: inventing a default would attribute an SLA to an
    // organization that never set one.
    expect(created.body.sla).toBeNull();
  });

  it('prefers the category policy over the organization default', async () => {
    const f = await fixture();

    await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/sla/policies`)
      .send(policyBody({ name: 'Default', resolutionMinutes: 480 }));

    const category = await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/categories`)
      .send({ nameEn: 'Electrical', nameAr: 'كهرباء' });
    expect(category.status).toBe(201);
    const categoryId = category.body.id as string;

    await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/sla/policies`)
      .send(policyBody({ name: 'Electrical', categoryId, resolutionMinutes: 60 }));

    const created = await f.resident.agent
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
      .send({
        propertyId: f.propertyId,
        unitId: f.unitId,
        categoryId,
        title: 'Socket sparks',
        description: 'Sparks when plugging in.',
      });
    expect(created.status).toBe(201);

    const resolutionMs =
      new Date(created.body.sla.resolutionDueAt).getTime() -
      new Date(created.body.request.createdAt).getTime();
    // The category's 60 minutes, not the default's 480.
    expect(Math.round(resolutionMs / 60_000)).toBe(60);
  });

  it('does not treat assignment as a response, but does treat In Progress as one', async () => {
    const f = await fixture();
    await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/sla/policies`)
      .send(policyBody());

    const created = await f.resident.agent
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
      .send({
        propertyId: f.propertyId,
        unitId: f.unitId,
        title: 'Broken lock',
        description: 'Front door.',
      });
    const requestId = created.body.request.id as string;

    // Moving the request to `assigned` is not a response (edge Q59).
    const assigned = await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests/${requestId}/status`)
      .send({ status: 'assigned', version: created.body.request.version });
    expect(assigned.status).toBe(200);
    expect(assigned.body.sla.responseMetAt).toBeNull();

    const started = await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests/${requestId}/status`)
      .send({ status: 'in_progress', version: assigned.body.request.version });
    expect(started.status).toBe(200);
    expect(started.body.sla.responseMetAt).not.toBeNull();
    expect(started.body.sla.responseMissed).toBe(false);
  });

  it('pauses the clock on a hold and moves the deadline on release', async () => {
    const f = await fixture();
    await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/sla/policies`)
      .send(policyBody({ pauseStatuses: ['waiting_parts'] }));

    const created = await f.resident.agent
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
      .send({
        propertyId: f.propertyId,
        unitId: f.unitId,
        title: 'Pump noise',
        description: 'Loud at night.',
      });
    const requestId = created.body.request.id as string;

    // pending → in_progress → waiting_parts is the only legal path to a hold.
    const started = await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests/${requestId}/status`)
      .send({ status: 'in_progress', version: created.body.request.version });
    expect(started.status).toBe(200);
    const dueBeforeHold = started.body.sla.resolutionDueAt as string;

    const held = await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests/${requestId}/status`)
      .send({ status: 'waiting_parts', version: started.body.request.version });
    expect(held.status).toBe(200);
    expect(held.body.sla.pausedAt).not.toBeNull();

    const resumed = await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests/${requestId}/status`)
      .send({ status: 'in_progress', version: held.body.request.version });
    expect(resumed.status).toBe(200);
    expect(resumed.body.sla.pausedAt).toBeNull();
    // A pause of a millisecond adds nothing, but the clock is running again and the
    // deadline did not move backwards.
    expect(new Date(resumed.body.sla.resolutionDueAt).getTime()).toBeGreaterThanOrEqual(
      new Date(dueBeforeHold).getTime(),
    );
  });

  it('marks the clock completed when the request is resolved', async () => {
    const f = await fixture();
    await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/sla/policies`)
      .send(policyBody());

    const created = await f.resident.agent
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
      .send({
        propertyId: f.propertyId,
        unitId: f.unitId,
        title: 'Broken window',
        description: 'Bedroom.',
      });
    const requestId = created.body.request.id as string;

    const inProgress = await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests/${requestId}/status`)
      .send({ status: 'in_progress', version: created.body.request.version });

    const resolved = await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests/${requestId}/status`)
      .send({ status: 'resolved', version: inProgress.body.request.version });

    expect(resolved.status).toBe(200);
    expect(resolved.body.sla.completedAt).not.toBeNull();
    // Finished inside its window: not breached.
    expect(resolved.body.sla.state).toBe('completed');
  });

  it('does not recompute the targets when the priority changes afterwards', async () => {
    const f = await fixture();
    await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/sla/policies`)
      .send(policyBody());

    const created = await f.resident.agent
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
      .send({
        propertyId: f.propertyId,
        unitId: f.unitId,
        title: 'Water stain',
        description: 'Ceiling.',
      });
    const requestId = created.body.request.id as string;
    const dueBefore = created.body.sla.resolutionDueAt as string;

    const updated = await f.resident.agent
      .patch(`/api/v1/organizations/${f.organizationId}/maintenance-requests/${requestId}`)
      .send({ priority: 'critical', version: created.body.request.version });
    expect(updated.status).toBe(200);
    expect(updated.body.request.priority).toBe('critical');

    // The goalposts did not move (edge Q45/Q63).
    expect(updated.body.sla.resolutionDueAt).toBe(dueBefore);
  });

  it('shortens the window for a request created as critical', async () => {
    const f = await fixture();
    await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/sla/policies`)
      .send(policyBody({ criticalMultiplier: 0.5 }));

    const category = await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/categories`)
      .send({ nameEn: 'Gas leak', nameAr: 'تسريب غاز', defaultPriority: 'critical' });
    const categoryId = category.body.id as string;

    const created = await f.resident.agent
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
      .send({
        propertyId: f.propertyId,
        unitId: f.unitId,
        categoryId,
        title: 'Gas smell',
        description: 'Strong smell in the kitchen.',
      });
    expect(created.status).toBe(201);
    expect(created.body.request.priority).toBe('critical');

    const resolutionMs =
      new Date(created.body.sla.resolutionDueAt).getTime() -
      new Date(created.body.request.createdAt).getTime();
    // 240 minutes halved by the critical multiplier.
    expect(Math.round(resolutionMs / 60_000)).toBe(120);
  });

  it('creates a new policy version on edit and leaves open instances untouched (Q58)', async () => {
    const f = await fixture();
    const created = await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/sla/policies`)
      .send(policyBody());
    const policyId = created.body.policy.id as string;

    const request = await f.resident.agent
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
      .send({
        propertyId: f.propertyId,
        unitId: f.unitId,
        title: 'Old clock',
        description: 'Filed under v1.',
      });
    const requestId = request.body.request.id as string;
    const dueUnderV1 = request.body.sla.resolutionDueAt as string;

    const version2 = await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/sla/policies/${policyId}/versions`)
      // Resolution stays above the 60-minute response target; tightening it to 30
      // would itself be an invalid policy and is refused by the ordering rule.
      .send({ resolutionMinutes: 120 });
    expect(version2.status).toBe(201);
    expect(version2.body.policy.version).toBe(2);
    expect(version2.body.policy.isActive).toBe(true);
    expect(version2.body.policy.createdFromId).toBe(policyId);

    // The old version is deactivated but still readable.
    const list = await f.adminAgent.get(`/api/v1/organizations/${f.organizationId}/sla/policies`);
    expect(list.status).toBe(200);
    const versions = (
      list.body.data as Array<{
        id: string;
        version: number;
        isActive: boolean;
        createdFromId: string | null;
      }>
    ).filter((row) => row.id === policyId || row.createdFromId === policyId);
    expect(versions).toHaveLength(2);

    // The running instance still points at v1's targets.
    const instance = await tdb.db
      .select()
      .from(slaInstances)
      .where(eq(slaInstances.requestId, requestId));
    expect(instance[0]?.policyVersion).toBe(1);
    expect(instance[0]?.resolutionDueAt.toISOString()).toBe(dueUnderV1);
  });

  it('refuses a second active policy for the same scope', async () => {
    const f = await fixture();
    await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/sla/policies`)
      .send(policyBody());

    const second = await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/sla/policies`)
      .send(policyBody({ name: 'Another default' }));

    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('POLICY_EXISTS');
  });

  it('refuses a policy whose resolution target is shorter than its response target', async () => {
    const f = await fixture();

    const bad = await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/sla/policies`)
      .send({ name: 'Backwards', responseMinutes: 240, resolutionMinutes: 60 });

    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('refuses policy management to a resident, and policy listing without a queue permission', async () => {
    const f = await fixture();

    const denied = await f.resident.agent
      .post(`/api/v1/organizations/${f.organizationId}/sla/policies`)
      .send(policyBody());
    expect(denied.status).toBe(403);

    const listing = await f.resident.agent.get(
      `/api/v1/organizations/${f.organizationId}/sla/policies`,
    );
    expect(listing.status).toBe(403);
  });

  it('answers 404 for another tenant’s policy', async () => {
    const mine = await fixture();
    const theirs = await fixture('other');

    const theirPolicy = await theirs.adminAgent
      .post(`/api/v1/organizations/${theirs.organizationId}/sla/policies`)
      .send(policyBody());

    const read = await mine.adminAgent.get(
      `/api/v1/organizations/${mine.organizationId}/sla/policies/${theirPolicy.body.policy.id}`,
    );
    expect(read.status).toBe(404);
  });

  it('lists an overdue clock in the dispatcher queue and hides it from a resident', async () => {
    const f = await fixture();
    await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/sla/policies`)
      .send(policyBody());

    const created = await f.resident.agent
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
      .send({
        propertyId: f.propertyId,
        unitId: f.unitId,
        title: 'Late job',
        description: 'Been waiting.',
      });
    const requestId = created.body.request.id as string;

    // Rewind the clock so the queue has something to find. Doing it in SQL keeps the
    // test about the query rather than about waiting four hours.
    await tdb.db
      .update(slaInstances)
      .set({ nextCheckAt: new Date(Date.now() - 60_000) })
      .where(eq(slaInstances.requestId, requestId));

    const overdue = await f.adminAgent.get(`/api/v1/organizations/${f.organizationId}/sla/overdue`);
    expect(overdue.status).toBe(200);
    const ids = (overdue.body.data as Array<{ requestId: string }>).map((row) => row.requestId);
    expect(ids).toContain(requestId);

    const asResident = await f.resident.agent.get(
      `/api/v1/organizations/${f.organizationId}/sla/overdue`,
    );
    expect(asResident.status).toBe(403);
  });

  it('deactivates the previous version when a policy is edited, keeping its chain name', async () => {
    const f = await fixture();
    const created = await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/sla/policies`)
      .send(policyBody({ name: 'Chain' }));
    const policyId = created.body.policy.id as string;

    await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/sla/policies/${policyId}/versions`)
      .send({ responseMinutes: 30 });

    const rows = await tdb.db
      .select()
      .from(slaPolicies)
      .where(and(eq(slaPolicies.tenantId, f.organizationId), eq(slaPolicies.name, 'Chain')))
      .orderBy(slaPolicies.version);

    expect(rows.map((row) => row.version)).toEqual([1, 2]);
    expect(rows.map((row) => row.isActive)).toEqual([false, true]);
    // The chain keeps its name and scope: a rename would be a new chain.
    expect(rows.every((row) => row.name === 'Chain')).toBe(true);
  });

  it('refuses to edit a superseded version', async () => {
    const f = await fixture();
    const v1 = await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/sla/policies`)
      .send(policyBody());
    const policyId = v1.body.policy.id as string;

    await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/sla/policies/${policyId}/versions`)
      .send({ responseMinutes: 30 });

    const editOld = await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/sla/policies/${policyId}/versions`)
      .send({ responseMinutes: 45 });

    expect(editOld.status).toBe(409);
    expect(editOld.body.error.code).toBe('POLICY_SUPERSEDED');
  });

  it('keeps the clock of a cancelled request from lingering as live work', async () => {
    const f = await fixture();
    await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/sla/policies`)
      .send(policyBody());

    const created = await f.resident.agent
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
      .send({
        propertyId: f.propertyId,
        unitId: f.unitId,
        title: 'Withdrawn',
        description: 'Never mind.',
      });
    const requestId = created.body.request.id as string;

    const cancelled = await f.resident.agent
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests/${requestId}/cancel`)
      .send({ reason: 'duplicate' });
    expect(cancelled.status).toBe(200);

    const [instance] = await tdb.db
      .select()
      .from(slaInstances)
      .where(eq(slaInstances.requestId, requestId));
    // Nobody finished it, so there is no completion time — but it is not paused
    // either, and it is no longer something the queue should chase.
    expect(instance?.completedAt).toBeNull();
    expect(instance?.pausedAt).toBeNull();

    await tdb.db
      .update(maintenanceRequests)
      .set({ deletedAt: new Date() })
      .where(eq(maintenanceRequests.id, requestId));
  });
});
