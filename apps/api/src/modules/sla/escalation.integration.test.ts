import {
  activityEvents,
  maintenanceRequests,
  notifications,
  slaEscalations,
  scanTenant,
  slaInstances,
  withTenant,
  type Database,
} from '@fixflow/db';
import * as schema from '@fixflow/db/schema';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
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

import { runSlaScan } from './scan.js';
import { SlaService } from './service.js';

/**
 * Breach, escalation, dedupe, and catch-up (P7-T4).
 *
 * The scan is exercised against the real database because every guarantee it makes is
 * a database guarantee: `IS NULL` is what makes a breach single-writer, the unique
 * escalation row is what makes a retry harmless, and a per-tenant transaction is what
 * keeps one organization's failure from rolling back another's. Mocking those would
 * test the mock.
 *
 * Time is always injected. A suite that waited four hours for a deadline would not
 * run, and one that compared against `Date.now()` would fail at midnight.
 */
describe('SLA scan and escalation', () => {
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
      webBaseUrl: 'https://app.fixflow.test',
    });

    app = createTestApp({
      env: { corsOrigins: ['https://app.fixflow.test'] },
      dependencies: {
        auth: new AuthService({
          db: tdb.db,
          emailQueue,
          sessions,
          webBaseUrl: 'https://app.fixflow.test',
        }),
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

  /**
   * The tenant-discovery connection.
   *
   * `sla_instances` is RLS-protected, so asking "whose clocks are due?" through the
   * app role correctly returns nothing. Discovery therefore uses an owner-bound
   * Drizzle instance over the container's owner connection — the same split the
   * production worker relies on, exercised here rather than stubbed.
   */
  function ownerDb(): Database {
    return drizzle(tdb.pool, { schema }) as unknown as Database;
  }

  async function fixture(suffix: string) {
    const adminAgent = await flow.signIn(`admin-${suffix}@example.test`);
    const organizationId = await flow.createTenant(adminAgent, suffix);

    const property = await adminAgent
      .post(`/api/v1/organizations/${organizationId}/properties`)
      .send({ name: 'Tower', code: 'TWR' });
    const building = await adminAgent
      .post(`/api/v1/organizations/${organizationId}/properties/${property.body.id}/buildings`)
      .send({ name: 'Block A' });
    const unit = await adminAgent
      .post(`/api/v1/organizations/${organizationId}/buildings/${building.body.id}/units`)
      .send({ label: 'A-1' });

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

  async function fileRequest(
    f: Awaited<ReturnType<typeof fixture>>,
    title: string,
  ): Promise<{ requestId: string; instanceId: string }> {
    const created = await f.resident.agent
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
      .send({ propertyId: f.propertyId, unitId: f.unitId, title, description: 'Broken.' });
    expect(created.status).toBe(201);

    const requestId = created.body.request.id as string;
    const [instance] = await tdb.db
      .select({ id: slaInstances.id })
      .from(slaInstances)
      .where(eq(slaInstances.requestId, requestId));
    if (instance === undefined) throw new Error('fileRequest: no clock was created');
    return { requestId, instanceId: instance.id };
  }

  /** Pushes a clock into the past so the scan has something to find. */
  async function makeOverdue(instanceId: string, hoursAgo: number): Promise<void> {
    const at = new Date(Date.now() - hoursAgo * 3_600_000);
    await tdb.db
      .update(slaInstances)
      .set({ responseDueAt: at, resolutionDueAt: at, nextCheckAt: at })
      .where(eq(slaInstances.id, instanceId));
  }

  it('breaches and escalates once, and a second scan adds nothing', async () => {
    const f = await fixture('once');
    await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/sla/policies`)
      .send({ name: 'Standard', responseMinutes: 60, resolutionMinutes: 240 });

    const { requestId, instanceId } = await fileRequest(f, 'Missed entirely');
    await makeOverdue(instanceId, 5);

    const first = await runSlaScan({ db: tdb.db, ownerDb: ownerDb() });
    expect(first.tenants).toBe(1);
    expect(first.breached).toBe(1);
    // One level per pass: the ladder announces the response first, even though the
    // resolution target is equally late. A single pass that fired all three levels
    // would be the burst Q61 exists to prevent.
    expect(first.escalations).toHaveLength(1);
    expect(first.escalations[0]?.reason).toBe('response_missed');

    // The next pass, still overdue, must not breach again — and must not skip ahead.
    // `next_check_at` is pushed back so the row is *re-read*: without that the pass
    // finds nothing simply because the previous pass moved the cursor, and the
    // guarantee goes untested.
    await tdb.db
      .update(slaInstances)
      .set({ nextCheckAt: new Date(Date.now() - 1_000) })
      .where(eq(slaInstances.id, instanceId));

    // The breach timestamp is unchanged by the second pass — the flag was claimed
    // once, and the `IS NULL` predicate is what refuses a second claim.
    const [afterFirst] = await tdb.db
      .select({ breachedAt: slaInstances.breachedAt })
      .from(slaInstances)
      .where(eq(slaInstances.id, instanceId));

    const second = await runSlaScan({ db: tdb.db, ownerDb: ownerDb() });
    expect(second.tenants).toBe(1);
    // The breach flag was already set; a second scan cannot claim it again.
    expect(second.breached).toBe(0);

    const [afterSecond] = await tdb.db
      .select({ breachedAt: slaInstances.breachedAt })
      .from(slaInstances)
      .where(eq(slaInstances.id, instanceId));
    expect(afterSecond?.breachedAt?.getTime()).toBe(afterFirst?.breachedAt?.getTime());
    // It advances exactly one rung: the resolution message, not the repeat.
    expect(second.escalations).toHaveLength(1);
    expect(second.escalations[0]?.reason).toBe('resolution_missed');

    const escalations = await tdb.db
      .select()
      .from(slaEscalations)
      .where(eq(slaEscalations.instanceId, instanceId));
    // Levels are unique per instance: the count is the number of distinct promises
    // broken, not the number of scans.
    const levels = escalations.map((row) => row.level);
    expect(new Set(levels).size).toBe(levels.length);
    expect(escalations.map((row) => row.level).sort()).toEqual([1, 2]);

    const [instance] = await tdb.db
      .select()
      .from(slaInstances)
      .where(eq(slaInstances.id, instanceId));
    expect(instance?.breachedAt).not.toBeNull();

    // The escalation is on the request's timeline, with no actor.
    const events = await tdb.db
      .select()
      .from(activityEvents)
      .where(
        and(
          eq(activityEvents.tenantId, f.organizationId),
          eq(activityEvents.requestId, requestId),
          eq(activityEvents.type, 'sla_escalated'),
        ),
      );
    expect(events.length).toBeGreaterThan(0);
    expect(events[0]?.actorMemberId).toBeNull();

    // The breach is also an inbox row for the people who can act: the dispatcher
    // in this fixture, and nobody else. The resident filed the request but is not
    // told about an internal service failure.
    const adminMembershipId = await flow.getMembershipId(f.adminAgent);
    const notified = await tdb.db
      .select()
      .from(notifications)
      .where(
        and(eq(notifications.tenantId, f.organizationId), eq(notifications.type, 'sla_breached')),
      );

    expect(notified.map((row) => row.recipientMemberId)).toEqual([
      adminMembershipId,
      adminMembershipId,
    ]);
    expect(notified.map((row) => (row.payload as Record<string, string>)['level']).sort()).toEqual([
      '1',
      '2',
    ]);
    expect(
      notified.every((row) => (row.payload as Record<string, string>)['requestId'] === requestId),
    ).toBe(true);
  });

  it('claims a breach once when two scan passes run on the same clock', async () => {
    const f = await fixture('race');
    await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/sla/policies`)
      .send({ name: 'Standard', responseMinutes: 60, resolutionMinutes: 240 });

    const { instanceId } = await fileRequest(f, 'Racing');
    await makeOverdue(instanceId, 5);

    // `scanTenant` is called directly, twice, in two transactions that each read the
    // row before either writes. This is the closest two processes can get: going
    // through `runSlaScan` would let the first pass move `next_check_at`, and the
    // second would simply not see the row — which tests the cursor, not the lock.
    const [outcomeA, outcomeB] = await Promise.all([
      withTenant(tdb.db, f.organizationId, (tx) => scanTenant(tx, f.organizationId, new Date())),
      withTenant(tdb.db, f.organizationId, (tx) => scanTenant(tx, f.organizationId, new Date())),
    ]);

    /**
     * **What this asserts, honestly.** The counter totals one — but with a bounded
     * pool the two transactions usually serialise, so a run where B observed A's write
     * also totals one. The assertion proves the *outcome* is single-claim; it does not
     * by itself prove the `IS NULL` predicate is what produced it (removing the
     * predicate still passes whenever the writes serialise). The predicate is kept
     * because it is the only thing that makes the guarantee true under real
     * concurrency, and it is named here as reasoned rather than covered.
     */
    expect(outcomeA.breached + outcomeB.breached).toBe(1);

    const escalations = await tdb.db
      .select()
      .from(slaEscalations)
      .where(eq(slaEscalations.instanceId, instanceId));
    const levels = escalations.map((row) => row.level);
    expect(new Set(levels).size).toBe(levels.length);

    // The database-level half of the guard, tested directly and unconditionally: a
    // second row for the same (instance, level) is refused. That is what makes a
    // retried job safe whatever order the passes interleaved in.
    await expect(
      tdb.db.insert(slaEscalations).values({
        tenantId: f.organizationId,
        instanceId,
        level: levels[0] ?? 1,
        reason: 'response_missed',
      }),
    ).rejects.toThrow(/duplicate key|unique/i);
  });

  it('raises the priority one step and stops at critical', async () => {
    const f = await fixture('bump');
    await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/sla/policies`)
      .send({ name: 'Standard', responseMinutes: 60, resolutionMinutes: 240 });

    const { requestId, instanceId } = await fileRequest(f, 'Escalating');
    await makeOverdue(instanceId, 5);

    await runSlaScan({ db: tdb.db, ownerDb: ownerDb() });

    const [afterFirst] = await tdb.db
      .select({ priority: maintenanceRequests.priority })
      .from(maintenanceRequests)
      .where(eq(maintenanceRequests.id, requestId));
    // medium → high on the first escalation.
    expect(afterFirst?.priority).toBe('high');

    // A second pass one minute later is a repeat breach: the priority climbs once
    // more, then critical is a ceiling rather than a fifth value.
    await tdb.db
      .update(slaInstances)
      .set({ nextCheckAt: new Date(Date.now() - 1_000) })
      .where(eq(slaInstances.id, instanceId));
    await runSlaScan({ db: tdb.db, ownerDb: ownerDb() });

    const [afterSecond] = await tdb.db
      .select({ priority: maintenanceRequests.priority })
      .from(maintenanceRequests)
      .where(eq(maintenanceRequests.id, requestId));
    expect(afterSecond?.priority).toBe('critical');

    await tdb.db
      .update(slaInstances)
      .set({ nextCheckAt: new Date(Date.now() - 1_000) })
      .where(eq(slaInstances.id, instanceId));
    await runSlaScan({ db: tdb.db, ownerDb: ownerDb() });

    const [afterThird] = await tdb.db
      .select({ priority: maintenanceRequests.priority })
      .from(maintenanceRequests)
      .where(eq(maintenanceRequests.id, requestId));
    // Still critical: the ceiling.
    expect(afterThird?.priority).toBe('critical');
  });

  it('does not escalate a clock that responded in time but has not resolved', async () => {
    const f = await fixture('responded');
    await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/sla/policies`)
      .send({ name: 'Standard', responseMinutes: 60, resolutionMinutes: 240 });

    const created = await f.resident.agent
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
      .send({
        propertyId: f.propertyId,
        unitId: f.unitId,
        title: 'Answered, still open',
        description: 'Somebody came.',
      });
    const requestId = created.body.request.id as string;

    await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests/${requestId}/status`)
      .send({ status: 'in_progress', version: created.body.request.version });

    const [instance] = await tdb.db
      .select()
      .from(slaInstances)
      .where(eq(slaInstances.requestId, requestId));
    if (instance === undefined) throw new Error('no instance');

    // The response target is in the past, but it was met.
    await tdb.db
      .update(slaInstances)
      .set({
        responseDueAt: new Date(Date.now() - 3 * 3_600_000),
        nextCheckAt: new Date(Date.now() - 3 * 3_600_000),
      })
      .where(eq(slaInstances.id, instance.id));

    const report = await runSlaScan({ db: tdb.db, ownerDb: ownerDb() });
    // Nothing is late: the response was answered and the resolution target is ahead.
    expect(report.breached).toBe(0);
    expect(report.escalations).toHaveLength(0);

    const escalations = await tdb.db
      .select()
      .from(slaEscalations)
      .where(eq(slaEscalations.instanceId, instance.id));
    expect(escalations).toHaveLength(0);
  });

  it('catches up over many overdue clocks in one pass, and reports how late it was', async () => {
    const f = await fixture('catchup');
    await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/sla/policies`)
      .send({ name: 'Standard', responseMinutes: 60, resolutionMinutes: 240 });

    const created: string[] = [];
    for (let index = 0; index < 12; index += 1) {
      const { instanceId } = await fileRequest(f, `Backlog ${index}`);
      await makeOverdue(instanceId, 6);
      created.push(instanceId);
    }

    // One pass, after a simulated outage. A worker that processed "one per tick"
    // would take twelve minutes to catch up; the point is that it does not.
    const report = await runSlaScan({ db: tdb.db, ownerDb: ownerDb() });

    expect(report.breached).toBe(12);
    // Six hours late, so the catch-up delta is measured in hours — the number an
    // operator reads after a restart.
    expect(report.catchUpDelayMs).toBeGreaterThan(5 * 3_600_000);

    const instances = await tdb.db
      .select()
      .from(slaInstances)
      .where(eq(slaInstances.tenantId, f.organizationId));
    expect(instances.every((row) => row.breachedAt !== null)).toBe(true);
  });

  it('keeps one tenant’s clocks out of another tenant’s scan', async () => {
    const mine = await fixture('tenant-a');
    const theirs = await fixture('tenant-b');

    for (const f of [mine, theirs]) {
      await f.adminAgent
        .post(`/api/v1/organizations/${f.organizationId}/sla/policies`)
        .send({ name: 'Standard', responseMinutes: 60, resolutionMinutes: 240 });
    }

    const mineClock = await fileRequest(mine, 'Mine');
    const theirsClock = await fileRequest(theirs, 'Theirs');
    await makeOverdue(mineClock.instanceId, 5);
    // Theirs is not due, so the scan should not even look at that tenant.
    await tdb.db
      .update(slaInstances)
      .set({ nextCheckAt: new Date(Date.now() + 3_600_000) })
      .where(eq(slaInstances.id, theirsClock.instanceId));

    const report = await runSlaScan({ db: tdb.db, ownerDb: ownerDb() });
    expect(report.tenants).toBe(1);
    expect(report.breached).toBe(1);

    const theirEscalations = await tdb.db
      .select()
      .from(slaEscalations)
      .where(eq(slaEscalations.tenantId, theirs.organizationId));
    expect(theirEscalations).toHaveLength(0);
  });

  it('does not scan a completed clock', async () => {
    const f = await fixture('completed');
    await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/sla/policies`)
      .send({ name: 'Standard', responseMinutes: 60, resolutionMinutes: 240 });

    const { instanceId } = await fileRequest(f, 'Done');
    await tdb.db
      .update(slaInstances)
      .set({
        completedAt: new Date(),
        nextCheckAt: new Date(Date.now() - 3_600_000),
      })
      .where(eq(slaInstances.id, instanceId));

    const report = await runSlaScan({ db: tdb.db, ownerDb: ownerDb() });
    expect(report.breached).toBe(0);
  });

  it('moves a clock’s next check to its first target instead of scanning it every minute', async () => {
    const f = await fixture('future');
    await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/sla/policies`)
      .send({ name: 'Standard', responseMinutes: 60, resolutionMinutes: 240 });

    const { instanceId } = await fileRequest(f, 'Not yet due');
    // Due in the future by its response target, but `next_check_at` says now, which
    // is the state a paused-then-resumed clock can reach.
    const responseDueAt = new Date(Date.now() + 3_600_000);
    await tdb.db
      .update(slaInstances)
      .set({ responseDueAt, nextCheckAt: new Date(Date.now() - 1_000) })
      .where(eq(slaInstances.id, instanceId));

    const report = await runSlaScan({ db: tdb.db, ownerDb: ownerDb() });
    expect(report.breached).toBe(0);

    const [instance] = await tdb.db
      .select()
      .from(slaInstances)
      .where(eq(slaInstances.id, instanceId));
    // Pushed out to the response target, so the next pass has nothing to do.
    expect(instance?.nextCheckAt.getTime()).toBe(responseDueAt.getTime());
  });

  it('records the detection time separately from the deadline it missed', async () => {
    const f = await fixture('detect');
    await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/sla/policies`)
      .send({ name: 'Standard', responseMinutes: 60, resolutionMinutes: 240 });

    const { instanceId } = await fileRequest(f, 'Late');
    await makeOverdue(instanceId, 8);

    const before = new Date();
    await runSlaScan({ db: tdb.db, ownerDb: ownerDb() });
    const after = new Date();

    const [instance] = await tdb.db
      .select()
      .from(slaInstances)
      .where(eq(slaInstances.id, instanceId));

    // The deadline is eight hours old; the breach was recorded just now. Keeping both
    // is what makes "how late were we?" answerable (edge Q57).
    expect(instance?.resolutionDueAt.getTime()).toBeLessThan(before.getTime() - 7 * 3_600_000);
    const detectedAt = instance?.breachedAt?.getTime() ?? 0;
    expect(detectedAt).toBeGreaterThanOrEqual(before.getTime() - 1_000);
    expect(detectedAt).toBeLessThanOrEqual(after.getTime() + 1_000);
  });

  it('never escalates a request the tenant has cancelled', async () => {
    const f = await fixture('cancelled');
    await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/sla/policies`)
      .send({ name: 'Standard', responseMinutes: 60, resolutionMinutes: 240 });

    const { requestId, instanceId } = await fileRequest(f, 'Withdrawn before anyone looked');
    await makeOverdue(instanceId, 6);

    const cancelled = await f.resident.agent
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests/${requestId}/cancel`)
      .send({ reason: 'no_longer_needed' });
    expect(cancelled.status).toBe(200);

    const report = await runSlaScan({ db: tdb.db, ownerDb: ownerDb() });

    // The clock is still open (nobody finished the work), so without the terminal
    // predicate the scanner would escalate a ticket the tenant withdrew — and raise
    // its priority while doing it.
    expect(report.breached).toBe(0);
    expect(report.escalations).toHaveLength(0);
  });

  it('does not breach a clock that is paused waiting for parts', async () => {
    const f = await fixture('paused');
    await f.adminAgent.post(`/api/v1/organizations/${f.organizationId}/sla/policies`).send({
      name: 'Standard',
      responseMinutes: 60,
      resolutionMinutes: 240,
      pauseStatuses: ['waiting_parts'],
    });

    const { requestId, instanceId } = await fileRequest(f, 'On hold');
    await makeOverdue(instanceId, 6);

    const manager = f.adminAgent;
    const moved = await manager
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests/${requestId}/status`)
      .send({ status: 'assigned', version: 1 });
    expect(moved.status).toBe(200);
    const started = await manager
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests/${requestId}/status`)
      .send({ status: 'in_progress', version: moved.body.request.version });
    expect(started.status).toBe(200);
    const held = await manager
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests/${requestId}/status`)
      .send({ status: 'waiting_parts', version: started.body.request.version });
    expect(held.status).toBe(200);

    const [instance] = await tdb.db
      .select({ pausedAt: slaInstances.pausedAt })
      .from(slaInstances)
      .where(eq(slaInstances.id, instanceId));
    expect(instance?.pausedAt).not.toBeNull();

    // The hold began six hours ago and the stored targets are an hour old, so the
    // request is *on time* while paused: the effective deadline is the stored one
    // pushed out by the pause. Comparing against the stored date instead — which is
    // what the scanner used to do — breaches a request that is legitimately held.
    const sixHoursAgo = new Date(Date.now() - 6 * 3_600_000);
    const anHourAgo = new Date(Date.now() - 3_600_000);
    await tdb.db
      .update(slaInstances)
      .set({
        pausedAt: sixHoursAgo,
        responseDueAt: anHourAgo,
        resolutionDueAt: anHourAgo,
        nextCheckAt: anHourAgo,
      })
      .where(eq(slaInstances.id, instanceId));

    const report = await runSlaScan({ db: tdb.db, ownerDb: ownerDb() });

    expect(report.breached).toBe(0);
    expect(report.escalations).toHaveLength(0);
  });
});
