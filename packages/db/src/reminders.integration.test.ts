import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  assignRole,
  createMembership,
  createOrganization,
  createProperty,
  createRequest,
  createRole,
  createUser,
  createWorkOrder,
  createWorkOrderAssignment,
  grantPermission,
} from '../test/factories.js';
import { startTestDatabase, type TestDatabase } from '../test/helpers/database.js';

import {
  purgeDeletedAttachments,
  purgeExpiredOrganizations,
  purgePendingAttachments,
} from './cleanup.js';
import {
  applyResolutionFollowUp,
  applyWorkOrderReminder,
  findReminderTargets,
} from './reminders.js';
import { activityEvents, maintenanceRequests, notifications } from './schema/index.js';
import { organizations } from './schema/organizations.js';
import { requestAttachments } from './schema/requests.js';
import { withTenant } from './tenant.js';

/**
 * The reminder and retention sweeps against real PostgreSQL (P8-T6).
 *
 * The worker's unit tests use a recording store, so this is where the SQL is
 * proved: the right person is nudged, the second pass writes nothing, a settled
 * request is closed exactly once with a system timeline entry, and a retention
 * sweep cannot reach an image that is on a request.
 */

const NOW = new Date('2026-11-30T12:00:00.000Z');
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const minutesAgo = (minutes: number): Date => new Date(NOW.getTime() - minutes * 60_000);

describe('reminders and retention', () => {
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

  async function fixture(suffix: string) {
    const org = await createOrganization(tdb.db, { slug: `remind-${suffix}` });
    const user = await createUser(tdb.db, { email: `remind-${suffix}@example.test`, locale: 'en' });
    const member = await createMembership(tdb.db, { tenantId: org.id, userId: user.id });
    const property = await createProperty(tdb.db, { tenantId: org.id });
    return { org, user, member, property };
  }

  async function assignedWorkOrder(
    tenantId: string,
    requestId: string,
    assignedAt: Date,
    overrides: { respondedAt?: Date } = {},
  ) {
    const workOrder = await createWorkOrder(tdb.db, { tenantId, requestId, status: 'assigned' });
    const technician = await createUser(tdb.db, { email: `tech-${workOrder.id}@example.test` });
    const member = await createMembership(tdb.db, { tenantId, userId: technician.id });
    await createWorkOrderAssignment(tdb.db, {
      tenantId,
      workOrderId: workOrder.id,
      memberId: member.id,
      assignedAt,
      ...overrides,
    });
    return { workOrder, member };
  }

  it('nudges the assignee once the priority window closes, and a second pass writes nothing', async () => {
    const f = await fixture('nudge');
    const request = await createRequest(tdb.db, {
      tenantId: f.org.id,
      propertyId: f.property.id,
      requesterMemberId: f.member.id,
      priority: 'high',
      status: 'assigned',
    });
    const { workOrder, member } = await assignedWorkOrder(f.org.id, request.id, minutesAgo(5 * 60));

    const first = await withTenant(tdb.db, f.org.id, (tx) =>
      applyWorkOrderReminder(tx, f.org.id, workOrder.id, NOW),
    );

    expect(first).toHaveLength(1);
    expect(first[0]?.recipientMemberId).toBe(member.id);
    expect(first[0]?.type).toBe('work_order_reminder');

    // The same day, a second sweep: the dedupe key refuses the duplicate.
    const second = await withTenant(tdb.db, f.org.id, (tx) =>
      applyWorkOrderReminder(tx, f.org.id, workOrder.id, NOW),
    );
    expect(second).toHaveLength(0);

    const rows = await tdb.db.select().from(notifications);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.payload).toMatchObject({ workOrderId: workOrder.id, stage: 'nudge' });
  });

  it('escalates to a dispatcher after the second window and never nudges a settled request', async () => {
    const f = await fixture('escalate');
    const request = await createRequest(tdb.db, {
      tenantId: f.org.id,
      propertyId: f.property.id,
      requesterMemberId: f.member.id,
      priority: 'high',
      status: 'assigned',
    });
    const { workOrder, member: technician } = await assignedWorkOrder(
      f.org.id,
      request.id,
      minutesAgo(9 * 60),
    );

    // A dispatcher: a role that allows request.assign.
    const dispatcherUser = await createUser(tdb.db, { email: 'dispatcher@example.test' });
    const dispatcher = await createMembership(tdb.db, {
      tenantId: f.org.id,
      userId: dispatcherUser.id,
    });
    const role = await createRole(tdb.db, { tenantId: f.org.id, name: 'Dispatcher' });
    await grantPermission(tdb.db, {
      tenantId: f.org.id,
      roleId: role.id,
      permissionKey: 'request.assign',
    });
    await assignRole(tdb.db, {
      tenantId: f.org.id,
      memberId: dispatcher.id,
      roleId: role.id,
    });

    const created = await withTenant(tdb.db, f.org.id, (tx) =>
      applyWorkOrderReminder(tx, f.org.id, workOrder.id, NOW),
    );

    expect(created.map((row) => row.recipientMemberId)).toEqual([dispatcher.id]);
    expect(created[0]?.recipientMemberId).not.toBe(technician.id);

    await tdb.db
      .update(maintenanceRequests)
      .set({ status: 'resolved', resolvedAt: NOW })
      .where(eq(maintenanceRequests.id, request.id));

    const after = await withTenant(tdb.db, f.org.id, (tx) =>
      applyWorkOrderReminder(tx, f.org.id, workOrder.id, NOW),
    );
    expect(after).toHaveLength(0);
  });

  it('reminds the requester at three days, and auto-closes at seven exactly once', async () => {
    const f = await fixture('resolution');
    const request = await createRequest(tdb.db, {
      tenantId: f.org.id,
      propertyId: f.property.id,
      requesterMemberId: f.member.id,
      status: 'resolved',
      resolvedAt: new Date(NOW.getTime() - 4 * DAY),
    });

    const reminded = await withTenant(tdb.db, f.org.id, (tx) =>
      applyResolutionFollowUp(tx, f.org.id, request.id, NOW),
    );
    expect(reminded.reminder?.type).toBe('request_resolution_reminder');
    expect(reminded.closed).toBeNull();
    expect(reminded.reminder?.recipientMemberId).toBe(f.member.id);

    const stillResolved = await tdb.db
      .select()
      .from(maintenanceRequests)
      .where(eq(maintenanceRequests.id, request.id));
    expect(stillResolved[0]?.status).toBe('resolved');

    // Past seven days the clock closes it, writes one system event, and notifies once.
    await tdb.db
      .update(maintenanceRequests)
      .set({ resolvedAt: new Date(NOW.getTime() - 8 * DAY) })
      .where(eq(maintenanceRequests.id, request.id));

    const closed = await withTenant(tdb.db, f.org.id, (tx) =>
      applyResolutionFollowUp(tx, f.org.id, request.id, NOW),
    );
    expect(closed.closed?.type).toBe('request_status_changed');

    const after = await withTenant(tdb.db, f.org.id, (tx) =>
      applyResolutionFollowUp(tx, f.org.id, request.id, NOW),
    );
    expect(after).toEqual({ reminder: null, closed: null });

    const requestRows = await tdb.db
      .select()
      .from(maintenanceRequests)
      .where(eq(maintenanceRequests.id, request.id));
    expect(requestRows[0]?.status).toBe('closed');
    expect(requestRows[0]?.closedAt).not.toBeNull();

    const events = await tdb.db.select().from(activityEvents);
    const closes = events.filter((row) => row.type === 'status_changed');
    expect(closes).toHaveLength(1);
    expect(closes[0]?.actorMemberId).toBeNull();
    expect(closes[0]?.data).toMatchObject({ reason: 'auto_closed_unconfirmed_resolution' });
  });

  it('discovers a due target across tenants without leaking anything but ids', async () => {
    const f = await fixture('discover');
    const request = await createRequest(tdb.db, {
      tenantId: f.org.id,
      propertyId: f.property.id,
      requesterMemberId: f.member.id,
      priority: 'critical',
    });
    const { workOrder } = await assignedWorkOrder(f.org.id, request.id, minutesAgo(45));

    const targets = await findReminderTargets(tdb.db, NOW);

    expect(targets).toHaveLength(1);
    expect(targets[0]).toEqual({
      tenantId: f.org.id,
      kind: 'work_order',
      workOrderId: workOrder.id,
      requestId: request.id,
    });
  });

  it('purges abandoned uploads and expired metadata, and never an attached image', async () => {
    const f = await fixture('uploads');
    const request = await createRequest(tdb.db, {
      tenantId: f.org.id,
      propertyId: f.property.id,
      requesterMemberId: f.member.id,
    });

    const base = {
      tenantId: f.org.id,
      uploadedByMemberId: f.member.id,
      storageKey: 'tenants/x/key.jpg',
      originalName: 'photo.jpg',
      contentType: 'image/jpeg',
      byteSize: 1024,
    };

    await tdb.db.insert(requestAttachments).values([
      { ...base, status: 'pending', createdAt: new Date(NOW.getTime() - 2 * DAY) },
      { ...base, storageKey: 'fresh', status: 'pending', createdAt: minutesAgo(30) },
      {
        ...base,
        storageKey: 'attached',
        status: 'attached',
        requestId: request.id,
        createdAt: new Date(NOW.getTime() - 10 * DAY),
      },
      {
        ...base,
        storageKey: 'deleted-old',
        status: 'attached',
        requestId: request.id,
        deletedAt: new Date(NOW.getTime() - 40 * DAY),
      },
      {
        ...base,
        storageKey: 'deleted-new',
        status: 'attached',
        requestId: request.id,
        deletedAt: new Date(NOW.getTime() - 5 * DAY),
      },
    ]);

    const orphans = await withTenant(tdb.db, f.org.id, (tx) =>
      purgePendingAttachments(tx, f.org.id, new Date(NOW.getTime() - DAY)),
    );
    const purged = await withTenant(tdb.db, f.org.id, (tx) =>
      purgeDeletedAttachments(tx, f.org.id, new Date(NOW.getTime() - 30 * DAY)),
    );

    expect(orphans).toBe(1);
    expect(purged).toBe(1);

    const remaining = await tdb.db.select().from(requestAttachments);
    expect(remaining.map((row) => row.storageKey).sort()).toEqual([
      'attached',
      'deleted-new',
      'fresh',
    ]);
  });

  it('purges an organization only once its grace window has closed', async () => {
    const expired = await createOrganization(tdb.db, {
      slug: 'grace-expired',
      deletedAt: new Date(NOW.getTime() - 31 * DAY),
      deletedGraceUntil: new Date(NOW.getTime() - DAY),
    });
    await createOrganization(tdb.db, {
      slug: 'grace-waiting',
      deletedAt: NOW,
      deletedGraceUntil: new Date(NOW.getTime() + DAY),
    });
    await createOrganization(tdb.db, { slug: 'grace-live' });

    const removed = await purgeExpiredOrganizations(tdb.db, NOW);
    expect(removed).toEqual([expired.id]);

    const survivors = await tdb.db.select().from(organizations);
    expect(survivors.map((row) => row.slug).sort()).toEqual(['grace-live', 'grace-waiting']);
  });
});
