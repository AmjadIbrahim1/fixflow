import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  assignRole,
  createMembership,
  createOrganization,
  createPreventiveSchedule,
  createProperty,
  createRole,
  createUser,
  grantPermission,
} from '../test/factories.js';
import { startTestDatabase, type TestDatabase } from '../test/helpers/database.js';

import { runPreventiveScan } from './preventive.js';
import {
  activityEvents,
  maintenanceRequests,
  notifications,
  preventiveRuns,
  preventiveSchedules,
  workOrders,
} from './schema/index.js';

/**
 * Preventive generation (P10-T5).
 *
 * The four cases the phase's edge cases name, plus the one that makes them safe to
 * run every minute:
 *
 *  - **Q86** — five missed weekly cycles produce **one** request, and the schedule
 *    jumps to the next *future* slot rather than replaying the backlog.
 *  - **Q87** — a previous job still open produces a notification and **no** new
 *    order, and the schedule does not advance (it keeps asking, once per cycle).
 *  - **Q88** — `from_completion` waits for the work to finish and resumes from the
 *    actual completion time.
 *  - Pausing the schedule stops generation, and a second pass changes nothing.
 */
const DAY = 24 * 60 * 60_000;
const NOW = new Date('2026-06-01T09:00:00.000Z');

describe('preventive maintenance', () => {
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

  /** A tenant with a dispatcher (so Q87 has somebody to tell) and a property. */
  async function fixture() {
    const org = await createOrganization(tdb.db, { slug: 'preventive-tenant' });
    const user = await createUser(tdb.db, { email: 'planner@example.test' });
    const member = await createMembership(tdb.db, { tenantId: org.id, userId: user.id });
    const role = await createRole(tdb.db, { tenantId: org.id, name: 'Dispatcher' });
    await grantPermission(tdb.db, {
      tenantId: org.id,
      roleId: role.id,
      permissionKey: 'request.view_all',
    });
    await assignRole(tdb.db, { tenantId: org.id, memberId: member.id, roleId: role.id });
    const property = await createProperty(tdb.db, { tenantId: org.id, name: 'Nile Tower' });

    return { org, member, property };
  }

  function scan(now = NOW) {
    return runPreventiveScan({ db: tdb.db, ownerDb: tdb.db, now });
  }

  it('generates one request for five missed cycles, then nothing on the next pass', async () => {
    const { org, member, property } = await fixture();
    const anchor = new Date(NOW.getTime() - 35 * DAY); // five weekly slots ago

    const schedule = await createPreventiveSchedule(tdb.db, {
      tenantId: org.id,
      propertyId: property.id,
      createdByMemberId: member.id,
      intervalDays: 7,
      nextRunAt: anchor,
    });

    const first = await scan();
    expect(first.generated).toBe(1);

    const requests = await tdb.db
      .select()
      .from(maintenanceRequests)
      .where(eq(maintenanceRequests.tenantId, org.id));
    expect(requests).toHaveLength(1);
    expect(requests[0]?.title).toBe(schedule.title);
    expect(requests[0]?.source).toBe('staff');
    expect(requests[0]?.status).toBe('pending');

    const orders = await tdb.db.select().from(workOrders).where(eq(workOrders.tenantId, org.id));
    expect(orders).toHaveLength(1);

    const runs = await tdb.db
      .select()
      .from(preventiveRuns)
      .where(eq(preventiveRuns.tenantId, org.id));
    expect(runs).toHaveLength(1);
    expect(runs[0]?.cycleDueAt.toISOString()).toBe(anchor.toISOString());

    const [after] = await tdb.db
      .select()
      .from(preventiveSchedules)
      .where(eq(preventiveSchedules.id, schedule.id));
    // Strictly in the future: the five missed slots were skipped, not replayed.
    expect(after?.nextRunAt?.getTime()).toBeGreaterThan(NOW.getTime());
    expect(after?.lastRunAt?.toISOString()).toBe(NOW.toISOString());

    const event = await tdb.db
      .select()
      .from(activityEvents)
      .where(
        and(eq(activityEvents.tenantId, org.id), eq(activityEvents.type, 'preventive_generated')),
      );
    expect(event).toHaveLength(1);
    expect(event[0]?.data).toMatchObject({ missedCycles: 5, scheduleId: schedule.id });

    // The second pass has nothing due, and does not duplicate anything.
    const second = await scan();
    expect(second.generated).toBe(0);
    expect(second.due).toBe(0);
  });

  it('alerts the dispatchers and creates no order while the previous one is open', async () => {
    const { org, member, property } = await fixture();

    const schedule = await createPreventiveSchedule(tdb.db, {
      tenantId: org.id,
      propertyId: property.id,
      createdByMemberId: member.id,
      intervalDays: 7,
      nextRunAt: new Date(NOW.getTime() - DAY),
    });

    expect((await scan()).generated).toBe(1);

    // The generated order is still `assigned`; the next slot comes due.
    await tdb.db
      .update(preventiveSchedules)
      .set({ nextRunAt: new Date(NOW.getTime() - 60_000) })
      .where(eq(preventiveSchedules.id, schedule.id));

    const blocked = await scan();
    expect(blocked.blocked).toBe(1);
    expect(blocked.generated).toBe(0);

    // One order, not two — and the schedule kept its slot, so it asks again.
    const orders = await tdb.db.select().from(workOrders).where(eq(workOrders.tenantId, org.id));
    expect(orders).toHaveLength(1);

    const [stillDue] = await tdb.db
      .select()
      .from(preventiveSchedules)
      .where(eq(preventiveSchedules.id, schedule.id));
    expect(stillDue?.nextRunAt?.getTime()).toBeLessThan(NOW.getTime());

    const alerts = await tdb.db
      .select()
      .from(notifications)
      .where(and(eq(notifications.tenantId, org.id), eq(notifications.type, 'preventive_blocked')));
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.recipientMemberId).toBe(member.id);

    // A second pass repeats the alert attempt; the unique key makes it a no-op.
    const again = await scan();
    expect(again.blocked).toBe(1);
    const stillOne = await tdb.db
      .select()
      .from(notifications)
      .where(eq(notifications.type, 'preventive_blocked'));
    expect(stillOne).toHaveLength(1);
  });

  it('resumes a from_completion schedule from the actual completion date', async () => {
    const { org, member, property } = await fixture();

    const schedule = await createPreventiveSchedule(tdb.db, {
      tenantId: org.id,
      propertyId: property.id,
      createdByMemberId: member.id,
      intervalDays: 30,
      mode: 'from_completion',
      nextRunAt: new Date(NOW.getTime() - DAY),
    });

    expect((await scan()).generated).toBe(1);

    const [waiting] = await tdb.db
      .select()
      .from(preventiveSchedules)
      .where(eq(preventiveSchedules.id, schedule.id));
    // Waiting for the work to finish: no date is invented.
    expect(waiting?.nextRunAt).toBeNull();

    // The job finished three weeks later than planned.
    const completedAt = new Date(NOW.getTime() + 21 * DAY);
    const [request] = await tdb.db
      .select()
      .from(maintenanceRequests)
      .where(eq(maintenanceRequests.tenantId, org.id));
    if (request === undefined) throw new Error('no generated request');
    await tdb.db
      .update(maintenanceRequests)
      .set({ status: 'resolved', resolvedAt: completedAt })
      .where(eq(maintenanceRequests.id, request.id));

    const resumed = await scan(completedAt);
    expect(resumed.resumed).toBe(1);

    const [scheduled] = await tdb.db
      .select()
      .from(preventiveSchedules)
      .where(eq(preventiveSchedules.id, schedule.id));
    expect(scheduled?.nextRunAt?.toISOString()).toBe(
      new Date(completedAt.getTime() + 30 * DAY).toISOString(),
    );
  });

  it('stops generating when the schedule is paused', async () => {
    const { org, member, property } = await fixture();

    await createPreventiveSchedule(tdb.db, {
      tenantId: org.id,
      propertyId: property.id,
      createdByMemberId: member.id,
      intervalDays: 7,
      nextRunAt: new Date(NOW.getTime() - DAY),
      isActive: false,
    });

    const report = await scan();
    expect(report.due).toBe(0);
    expect(report.generated).toBe(0);

    const requests = await tdb.db
      .select()
      .from(maintenanceRequests)
      .where(eq(maintenanceRequests.tenantId, org.id));
    expect(requests).toHaveLength(0);
  });

  it('refuses a second run for the same cycle at the database', async () => {
    const { org, member, property } = await fixture();
    const cycle = new Date(NOW.getTime() - DAY);

    const schedule = await createPreventiveSchedule(tdb.db, {
      tenantId: org.id,
      propertyId: property.id,
      createdByMemberId: member.id,
      intervalDays: 7,
      nextRunAt: cycle,
    });

    await scan();

    const [request] = await tdb.db
      .select()
      .from(maintenanceRequests)
      .where(eq(maintenanceRequests.tenantId, org.id));
    const [order] = await tdb.db.select().from(workOrders).where(eq(workOrders.tenantId, org.id));
    if (request === undefined || order === undefined) throw new Error('nothing generated');

    await expect(
      tdb.db.insert(preventiveRuns).values({
        tenantId: org.id,
        scheduleId: schedule.id,
        requestId: request.id,
        workOrderId: order.id,
        cycleDueAt: cycle,
      }),
    ).rejects.toThrow(/duplicate key|unique/i);
  });
});
