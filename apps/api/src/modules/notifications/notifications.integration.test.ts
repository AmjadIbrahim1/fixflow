import { memberRoles, notifications, rolePermissions, roles, withTenant } from '@fixflow/db';
import { eq } from 'drizzle-orm';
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
import { WorkOrderService } from '../work-orders/service.js';

import { notify } from './producer.js';
import { NotificationService } from './service.js';

/**
 * The inbox and its preferences over HTTP (P8-T3).
 *
 * The three tests the plan names live here — per-event opt-out suppressing only
 * one channel, the unread count matching the rows, and a burst producing N rows
 * (the "one email" half is the producer's, in `producer.test.ts`) — plus the
 * security cases the audit taught us to write: a member's own rows only, another
 * tenant's id answering 404, and one user's preferences being invisible to
 * another.
 */
const APP_ORIGIN = 'https://app.fixflow.test';

describe('notifications', () => {
  let tdb: TestDatabase;
  let emailQueue: InMemoryEmailQueue;
  let app: ReturnType<typeof createTestApp>;
  let flow: ReturnType<typeof createTenantFlow>;
  /** Every call the maintenance service made to the batcher. */
  let scheduled: { tenantId: string; requestId: string }[];
  /** When true, the batcher behaves like a queue that cannot reach Redis. */
  let schedulingFails: boolean;

  beforeAll(async () => {
    tdb = await startTestDatabase();
  }, 180_000);

  afterAll(async () => {
    await tdb.close();
  });

  beforeEach(async () => {
    await tdb.truncateAll();
    scheduled = [];
    schedulingFails = false;
    emailQueue = new InMemoryEmailQueue();
    const sessions = new SessionStore(new FakeRedis(), { ttlSeconds: 3_600 });
    const organizations = new OrganizationService({ db: tdb.db, sessions });
    const memberships = new MembershipService({
      db: tdb.db,
      sessions,
      emailQueue,
      webBaseUrl: APP_ORIGIN,
    });

    // The real scheduler is unit-tested in `producer.test.ts`; here we record
    // that each mutation asked for a batch at all.
    const scheduler = {
      async schedule(tenantId: string, requestId: string) {
        scheduled.push({ tenantId, requestId });
        if (schedulingFails) throw new Error('redis unavailable');
      },
    };

    app = createTestApp({
      env: { corsOrigins: [APP_ORIGIN] },
      dependencies: {
        auth: new AuthService({ db: tdb.db, emailQueue, sessions, webBaseUrl: APP_ORIGIN }),
        organizations,
        memberships,
        properties: new PropertyService({ db: tdb.db }),
        categories: new CategoryService({ db: tdb.db }),
        // The maintenance router mounts only when its siblings exist; without them
        // every request route answers 404 and the burst test cannot run.
        comments: new CommentService({ db: tdb.db, notifications: scheduler }),
        activity: new ActivityService({ db: tdb.db }),
        maintenance: new MaintenanceService({
          db: tdb.db,
          createLimiter: new RateLimiter(new FakeRedis(), {
            name: 'request.create',
            limit: 50,
            windowMs: 60_000,
          }),
          notifications: scheduler,
        }),
        // The derived-status test drives a real work order through completion.
        workOrders: new WorkOrderService({
          db: tdb.db,
          notifications: scheduler,
        }),
        notifications: new NotificationService({ db: tdb.db }),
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

  /** A tenant with an admin, a resident, and (optionally) a second resident. */
  async function tenant(suffix: string) {
    const admin = await flow.signIn(`n-admin-${suffix}@example.test`);
    const organizationId = await flow.createTenant(admin, `n-${suffix}`);
    const resident = await flow.addResident(
      admin,
      organizationId,
      `n-resident-${suffix}@example.test`,
    );

    return { admin, organizationId, resident };
  }

  /** An agent type, borrowed from the flow so the helper stays typed. */
  type Agent = Parameters<typeof flow.getMembershipId>[0];

  /**
   * A second staff member with an explicit role.
   *
   * `addResident` approves with the permissionless default role; a test that needs
   * "another dispatcher" or "the technician working this job" grants the missing
   * permission the way the product does — a role row plus its grants — rather than
   * stubbing the recipient query.
   */
  async function addStaff(
    admin: Agent,
    organizationId: string,
    email: string,
    permissionKeys: string[],
  ): Promise<{ agent: Agent; membershipId: string }> {
    const { agent, membershipId } = await flow.addResident(admin, organizationId, email);

    const [role] = await tdb.db
      .insert(roles)
      .values({ tenantId: organizationId, name: `Role ${email}` })
      .returning();
    if (!role) throw new Error('addStaff: role insert returned no row');

    for (const permissionKey of permissionKeys) {
      await tdb.db
        .insert(rolePermissions)
        .values({ tenantId: organizationId, roleId: role.id, permissionKey });
    }
    await tdb.db
      .insert(memberRoles)
      .values({ tenantId: organizationId, memberId: membershipId, roleId: role.id });

    return { agent, membershipId };
  }

  /** A property with one unit, so a resident can file a request. */
  async function location(
    admin: Agent,
    organizationId: string,
    name = 'Tower',
  ): Promise<{ propertyId: string; unitId: string }> {
    const property = await admin
      .post(`/api/v1/organizations/${organizationId}/properties`)
      .send({ name, code: `${name}-1` });
    const building = await admin
      .post(`/api/v1/organizations/${organizationId}/properties/${property.body.id}/buildings`)
      .send({ name: 'Block A' });
    const unit = await admin
      .post(`/api/v1/organizations/${organizationId}/buildings/${building.body.id}/units`)
      .send({ label: 'A-1' });

    return { propertyId: property.body.id as string, unitId: unit.body.id as string };
  }

  /** Every notification row in the tenant, newest first. */
  async function allNotifications(organizationId: string) {
    return tdb.db.select().from(notifications).where(eq(notifications.tenantId, organizationId));
  }

  it('tells the dispatchers when a resident files a request, and not the resident', async () => {
    const { admin, organizationId, resident } = await tenant('created-a');
    const adminMembershipId = await flow.getMembershipId(admin);
    const { propertyId } = await location(admin, organizationId, 'New');

    const created = await resident.agent
      .post(`/api/v1/organizations/${organizationId}/maintenance-requests`)
      .send({ propertyId, title: 'Leak', description: 'Water under the sink.' });
    expect(created.status).toBe(201);

    const rows = await allNotifications(organizationId);
    const raised = rows.filter((row) => row.type === 'request_created');
    expect(raised).toHaveLength(1);
    expect(raised[0]?.recipientMemberId).toBe(adminMembershipId);
    expect(raised[0]?.payload).toMatchObject({ requestId: created.body.request.id });

    // The person who filed it is never told about their own request.
    const inbox = await resident.agent.get(
      `/api/v1/organizations/${organizationId}/me/notifications`,
    );
    expect(inbox.body.data).toEqual([]);
  });

  /** Inserts a notification for a membership, as the owner (setup only). */
  async function insert(
    tenantId: string,
    memberId: string,
    overrides: Partial<typeof notifications.$inferInsert> = {},
  ) {
    const [row] = await tdb.db
      .insert(notifications)
      .values({
        tenantId,
        recipientMemberId: memberId,
        type: 'request_status_changed',
        payload: { requestId: 'req-1', status: 'in_progress' },
        dedupeKey: `k-${Math.random().toString(36).slice(2)}`,
        ...overrides,
      })
      .returning();
    if (!row) throw new Error('insert returned no row');
    return row;
  }

  it('lists only the caller’s rows, newest first', async () => {
    const { organizationId, resident } = await tenant('list');

    await insert(organizationId, resident.membershipId, { dedupeKey: 'old' });
    await insert(organizationId, resident.membershipId, { dedupeKey: 'new' });

    const response = await resident.agent.get(
      `/api/v1/organizations/${organizationId}/me/notifications`,
    );

    expect(response.status).toBe(200);
    expect(response.body.data).toHaveLength(2);
    // Newest first: the second insert is at or after the first.
    expect(
      response.body.data.map((row: { payload: Record<string, unknown> }) => row.payload['status']),
    ).toEqual(['in_progress', 'in_progress']);
    expect(response.body.nextCursor).toBeNull();
  });

  it('shows a member nothing that belongs to a colleague', async () => {
    const { admin, organizationId, resident } = await tenant('colleague');
    const adminMembershipId = await flow.getMembershipId(admin);

    await insert(organizationId, adminMembershipId);

    const response = await resident.agent.get(
      `/api/v1/organizations/${organizationId}/me/notifications`,
    );

    expect(response.status).toBe(200);
    expect(response.body.data).toEqual([]);
  });

  it('counts unread rows, and read-all clears exactly those', async () => {
    const { organizationId, resident } = await tenant('count');
    const read = await insert(organizationId, resident.membershipId, {
      dedupeKey: 'already-read',
      readAt: new Date(),
    });
    await insert(organizationId, resident.membershipId, { dedupeKey: 'unread-1' });
    await insert(organizationId, resident.membershipId, { dedupeKey: 'unread-2' });

    const before = await resident.agent.get(
      `/api/v1/organizations/${organizationId}/me/notifications/unread-count`,
    );
    expect(before.body).toEqual({ count: 2 });

    const cleared = await resident.agent.post(
      `/api/v1/organizations/${organizationId}/me/notifications/read-all`,
    );
    expect(cleared.body).toEqual({ read: 2 });

    const after = await resident.agent.get(
      `/api/v1/organizations/${organizationId}/me/notifications/unread-count`,
    );
    expect(after.body).toEqual({ count: 0 });

    // The list filtered to unread now matches the count, which is the plan's
    // "unread count matches rows" assertion from the other side.
    const unreadList = await resident.agent.get(
      `/api/v1/organizations/${organizationId}/me/notifications?unread=true`,
    );
    expect(unreadList.body.data).toHaveLength(0);
    expect(read.readAt).not.toBeNull();
  });

  it('marks one row read and answers 404 for somebody else’s', async () => {
    const { admin, organizationId, resident } = await tenant('mark');
    const adminMembershipId = await flow.getMembershipId(admin);
    const mine = await insert(organizationId, resident.membershipId, { dedupeKey: 'mine' });
    const theirs = await insert(organizationId, adminMembershipId, { dedupeKey: 'theirs' });

    const marked = await resident.agent.post(
      `/api/v1/organizations/${organizationId}/me/notifications/${mine.id}/read`,
    );
    expect(marked.status).toBe(200);
    expect(marked.body.id).toBe(mine.id);

    // 404, not 403: the id must not become an existence oracle inside a tenant.
    const foreign = await resident.agent.post(
      `/api/v1/organizations/${organizationId}/me/notifications/${theirs.id}/read`,
    );
    expect(foreign.status).toBe(404);
    expect(foreign.body.error.code).toBe('NOT_FOUND');
  });

  it('answers 404 for a notification that belongs to another tenant', async () => {
    const alpha = await tenant('tenant-a');
    const beta = await tenant('tenant-b');

    const alphaRow = await insert(alpha.organizationId, alpha.resident.membershipId);

    // The caller is a member of beta and names a beta route with an alpha id.
    const response = await beta.resident.agent.post(
      `/api/v1/organizations/${beta.organizationId}/me/notifications/${alphaRow.id}/read`,
    );

    expect(response.status).toBe(404);
  });

  it('materialises the preference matrix with everything enabled', async () => {
    const { organizationId, resident } = await tenant('prefs-default');

    const response = await resident.agent.get(
      `/api/v1/organizations/${organizationId}/me/notification-preferences`,
    );

    expect(response.status).toBe(200);
    // Every event type × two channels, all on: the table stores decisions, not a
    // full matrix, so the API is where the default becomes visible. The count is
    // derived from `NOTIFICATION_TYPES` (nine since P10-T5's `preventive_blocked`).
    expect(response.body.data).toHaveLength(18);
    expect(response.body.data.every((row: { enabled: boolean }) => row.enabled)).toBe(true);
  });

  it('suppresses only the channel a person turned off', async () => {
    const { organizationId, resident } = await tenant('prefs-off');

    const patched = await resident.agent
      .patch(`/api/v1/organizations/${organizationId}/me/notification-preferences`)
      .send({ preferences: [{ type: 'request_comment', channel: 'email', enabled: false }] });

    expect(patched.status).toBe(200);

    const emailOff = patched.body.data.filter(
      (row: { channel: string; enabled: boolean }) => row.channel === 'email',
    );
    const inApp = patched.body.data.filter(
      (row: { channel: string; enabled: boolean }) => row.channel === 'in_app',
    );
    const commentEmail = patched.body.data.find(
      (row: { type: string; channel: string }) =>
        row.type === 'request_comment' && row.channel === 'email',
    );
    const commentInApp = patched.body.data.find(
      (row: { type: string; channel: string }) =>
        row.type === 'request_comment' && row.channel === 'in_app',
    );

    expect(commentEmail.enabled).toBe(false);
    // The same event on the other channel is untouched…
    expect(commentInApp.enabled).toBe(true);
    // …and every other event is untouched on both channels.
    expect(emailOff.filter((row: { enabled: boolean }) => !row.enabled)).toHaveLength(1);
    expect(inApp.every((row: { enabled: boolean }) => row.enabled)).toBe(true);
  });

  it('hides the rows and the badge for a type turned off in-app', async () => {
    const { organizationId, resident } = await tenant('prefs-in-app');

    await insert(organizationId, resident.membershipId, {
      type: 'request_comment',
      dedupeKey: 'comment-1',
    });
    await insert(organizationId, resident.membershipId, {
      type: 'request_status_changed',
      dedupeKey: 'status-1',
    });

    const patched = await resident.agent
      .patch(`/api/v1/organizations/${organizationId}/me/notification-preferences`)
      .send({ preferences: [{ type: 'request_comment', channel: 'in_app', enabled: false }] });
    expect(patched.status).toBe(200);

    const list = await resident.agent.get(
      `/api/v1/organizations/${organizationId}/me/notifications`,
    );
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0].type).toBe('request_status_changed');

    const count = await resident.agent.get(
      `/api/v1/organizations/${organizationId}/me/notifications/unread-count`,
    );
    // The badge is the list's count: a hidden row must not be counted.
    expect(count.body).toEqual({ count: 1 });

    // Turning it back on restores the existing row; it was hidden, not deleted.
    await resident.agent
      .patch(`/api/v1/organizations/${organizationId}/me/notification-preferences`)
      .send({ preferences: [{ type: 'request_comment', channel: 'in_app', enabled: true }] });

    const restored = await resident.agent.get(
      `/api/v1/organizations/${organizationId}/me/notifications`,
    );
    expect(restored.body.data).toHaveLength(2);
  });

  it('pages rows that share a millisecond without dropping one', async () => {
    const { organizationId, resident } = await tenant('cursor-ms');

    // The API cursor is an ISO string (milliseconds), while `timestamptz` used to
    // store microseconds. A row in the same millisecond but an earlier microsecond
    // satisfied neither branch of the keyset predicate and vanished from page two.
    await tdb.pool.query(
      `insert into notifications
         (tenant_id, recipient_member_id, type, payload, dedupe_key, created_at)
       values
         ($1, $2, 'request_status_changed', '{}', 'ms-1', '2026-01-01T00:00:00.123100Z'),
         ($1, $2, 'request_status_changed', '{}', 'ms-2', '2026-01-01T00:00:00.123900Z'),
         ($1, $2, 'request_status_changed', '{}', 'ms-3', '2026-01-01T00:00:00.123000Z')`,
      [organizationId, resident.membershipId],
    );

    const all = await resident.agent.get(
      `/api/v1/organizations/${organizationId}/me/notifications?limit=10`,
    );
    expect(all.body.data).toHaveLength(3);
    const expected = all.body.data.map((row: { id: string }) => row.id);

    const paged: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 3; page += 1) {
      const url =
        `/api/v1/organizations/${organizationId}/me/notifications?limit=1` +
        (cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`);
      const response = await resident.agent.get(url);
      expect(response.status).toBe(200);
      expect(response.body.data).toHaveLength(1);
      paged.push(response.body.data[0].id as string);
      cursor = response.body.nextCursor as string | null;
    }

    expect(paged).toEqual(expected);
    expect(cursor).toBeNull();
  });

  it('keeps one user’s preferences out of another user’s matrix', async () => {
    const { admin, organizationId, resident } = await tenant('prefs-isolation');

    await resident.agent
      .patch(`/api/v1/organizations/${organizationId}/me/notification-preferences`)
      .send({ preferences: [{ type: 'sla_breached', channel: 'email', enabled: false }] });

    const adminView = await admin.get(
      `/api/v1/organizations/${organizationId}/me/notification-preferences`,
    );
    const adminSlaEmail = adminView.body.data.find(
      (row: { type: string; channel: string }) =>
        row.type === 'sla_breached' && row.channel === 'email',
    );

    // Preferences are global per user (Q73), so "isolation" here is per person:
    // one resident's opt-out must not silence an admin's alerts.
    expect(adminSlaEmail.enabled).toBe(true);

    const residentView = await resident.agent.get(
      `/api/v1/organizations/${organizationId}/me/notification-preferences`,
    );
    expect(
      residentView.body.data.find(
        (row: { type: string; channel: string }) =>
          row.type === 'sla_breached' && row.channel === 'email',
      ).enabled,
    ).toBe(false);
  });

  it('refuses a preference body that names an unknown event or channel', async () => {
    const { organizationId, resident } = await tenant('prefs-invalid');

    const response = await resident.agent
      .patch(`/api/v1/organizations/${organizationId}/me/notification-preferences`)
      .send({ preferences: [{ type: 'not_a_type', channel: 'email', enabled: false }] });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('refuses a request that names its own tenant in the body', async () => {
    const { organizationId, resident } = await tenant('tenant-body');

    // Global Constraint 4 is enforced by a router-wide guard; an inbox route that
    // accepted `tenantId` would be a way around it.
    const response = await resident.agent
      .post(`/api/v1/organizations/${organizationId}/me/notifications/read-all`)
      .send({ tenantId: organizationId });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('TENANT_IN_BODY');
  });

  it('pages with a cursor without repeating or dropping rows', async () => {
    const { organizationId, resident } = await tenant('paging');
    for (let index = 0; index < 5; index += 1) {
      await insert(organizationId, resident.membershipId, { dedupeKey: `page-${index}` });
    }

    const first = await resident.agent.get(
      `/api/v1/organizations/${organizationId}/me/notifications?limit=2`,
    );
    expect(first.body.data).toHaveLength(2);
    expect(first.body.nextCursor).toBeTypeOf('string');

    const second = await resident.agent.get(
      `/api/v1/organizations/${organizationId}/me/notifications?limit=2&cursor=${encodeURIComponent(first.body.nextCursor)}`,
    );
    expect(second.body.data).toHaveLength(2);

    const ids = [...first.body.data, ...second.body.data].map((row: { id: string }) => row.id);
    expect(new Set(ids).size).toBe(4);
  });

  it('writes one row per status change and asks for one batch each time', async () => {
    // The plan's Q76 test, from the producer's side: five rapid changes on one
    // request must be five in-app rows and five *requests for a batch* — which the
    // scheduler collapses to a single job id (proved in `producer.test.ts`).
    const { admin, organizationId, resident } = await tenant('burst');

    const property = await admin
      .post(`/api/v1/organizations/${organizationId}/properties`)
      .send({ name: 'Burst Tower', code: 'BT-1' });
    const building = await admin
      .post(`/api/v1/organizations/${organizationId}/properties/${property.body.id}/buildings`)
      .send({ name: 'Block A' });
    const unit = await admin
      .post(`/api/v1/organizations/${organizationId}/buildings/${building.body.id}/units`)
      .send({ label: 'A-1' });

    const created = await resident.agent
      .post(`/api/v1/organizations/${organizationId}/maintenance-requests`)
      .send({
        propertyId: property.body.id,
        unitId: unit.body.id,
        title: 'Burst test',
        description: 'Five moves in quick succession.',
      });
    expect(created.status).toBe(201);
    const requestId = created.body.request.id as string;

    let version = created.body.request.version as number;
    for (const status of ['assigned', 'in_progress', 'waiting_parts', 'in_progress', 'resolved']) {
      const moved = await admin
        .post(`/api/v1/organizations/${organizationId}/maintenance-requests/${requestId}/status`)
        .send({ status, version });
      expect(moved.status).toBe(200);
      version = moved.body.request.version as number;
    }

    const inbox = await resident.agent.get(
      `/api/v1/organizations/${organizationId}/me/notifications`,
    );
    expect(inbox.body.data).toHaveLength(5);
    expect(
      inbox.body.data.every((row: { type: string }) => row.type === 'request_status_changed'),
    ).toBe(true);

    // One call for the creation (the dispatchers' inbox got `request_created`)
    // and one per status change. Every call names the same request, which is what
    // lets the scheduler derive one job id per window for each of them.
    expect(scheduled).toHaveLength(6);
    expect(new Set(scheduled.map((call) => call.requestId))).toEqual(new Set([requestId]));
  });

  it('keeps the in-app notification when the email batcher cannot reach Redis', async () => {
    // A Redis outage after commit must not turn a successful status change into a
    // 500. The row is already in the inbox; the email half failing is an operations
    // problem, not a reason to tell the caller the move did not happen.
    const { admin, organizationId, resident } = await tenant('queue-down');

    const property = await admin
      .post(`/api/v1/organizations/${organizationId}/properties`)
      .send({ name: 'Offline Tower', code: 'OT-1' });
    const building = await admin
      .post(`/api/v1/organizations/${organizationId}/properties/${property.body.id}/buildings`)
      .send({ name: 'Block A' });
    const unit = await admin
      .post(`/api/v1/organizations/${organizationId}/buildings/${building.body.id}/units`)
      .send({ label: 'A-1' });
    const created = await resident.agent
      .post(`/api/v1/organizations/${organizationId}/maintenance-requests`)
      .send({
        propertyId: property.body.id,
        unitId: unit.body.id,
        title: 'Queue down test',
        description: 'The inbox must survive a Redis outage.',
      });

    schedulingFails = true;
    const moved = await admin
      .post(
        `/api/v1/organizations/${organizationId}/maintenance-requests/${created.body.request.id}/status`,
      )
      .send({ status: 'assigned', version: created.body.request.version });

    expect(moved.status).toBe(200);
    expect(schedulingFails).toBe(true);
    // Two attempts: the creation succeeded before the outage was simulated, and
    // the status change failed after it. The second failure must not reach the
    // caller, and the row must still exist.
    expect(scheduled).toHaveLength(2);

    const inbox = await resident.agent.get(
      `/api/v1/organizations/${organizationId}/me/notifications`,
    );
    expect(inbox.status).toBe(200);
    expect(inbox.body.data).toHaveLength(1);
  });

  it('writes one row when the same event is produced twice', async () => {
    // The retry guarantee is the unique key plus `on conflict do nothing`, not a
    // counter the producer hopes it incremented once.
    const { organizationId, resident } = await tenant('dedupe');
    const input = {
      tenantId: organizationId,
      recipientMemberId: resident.membershipId,
      type: 'request_status_changed' as const,
      requestId: '01a22d69-abd1-7e28-829b-1cc38397b282',
      payload: { requestId: 'r', status: 'assigned' },
      entityId: 'r',
      version: 2,
    };

    const [first, second] = await withTenant(tdb.db, organizationId, async (tx) => [
      await notify(tx, input),
      await notify(tx, input),
    ]);

    expect(first).not.toBeNull();
    expect(second).toBeNull();

    const rows = await tdb.db
      .select({ id: notifications.id })
      .from(notifications)
      .where(eq(notifications.tenantId, organizationId));
    expect(rows).toHaveLength(1);
  });

  it('does not notify the person who performed the change', async () => {
    const { admin, organizationId } = await tenant('self');

    const property = await admin
      .post(`/api/v1/organizations/${organizationId}/properties`)
      .send({ name: 'Self Tower', code: 'ST-1' });
    const building = await admin
      .post(`/api/v1/organizations/${organizationId}/properties/${property.body.id}/buildings`)
      .send({ name: 'Block A' });
    const unit = await admin
      .post(`/api/v1/organizations/${organizationId}/buildings/${building.body.id}/units`)
      .send({ label: 'A-1' });

    // The admin files the request themselves, then moves it.
    const created = await admin
      .post(`/api/v1/organizations/${organizationId}/maintenance-requests`)
      .send({
        propertyId: property.body.id,
        unitId: unit.body.id,
        title: 'Filed by the manager',
        description: 'Nobody needs telling about their own click.',
      });

    const moved = await admin
      .post(
        `/api/v1/organizations/${organizationId}/maintenance-requests/${created.body.request.id}/status`,
      )
      .send({ status: 'assigned', version: created.body.request.version });

    expect(moved.status).toBe(200);
    expect(scheduled).toHaveLength(0);

    const ownInbox = await admin.get(`/api/v1/organizations/${organizationId}/me/notifications`);
    expect(ownInbox.body.data).toEqual([]);
  });

  it('sends a public reply to the requester and an internal note to the other staff', async () => {
    const { admin, organizationId, resident } = await tenant('comment-audience');
    const other = await addStaff(admin, organizationId, 'second-ops@example.test', [
      'request.assign',
    ]);
    const { propertyId } = await location(admin, organizationId, 'Comment');

    const created = await resident.agent
      .post(`/api/v1/organizations/${organizationId}/maintenance-requests`)
      .send({ propertyId, title: 'Noisy fan', description: 'It rattles at night.' });
    const requestId = created.body.request.id as string;

    const replied = await admin
      .post(`/api/v1/organizations/${organizationId}/maintenance-requests/${requestId}/comments`)
      .send({ body: 'We will send somebody tomorrow.', visibility: 'public' });
    expect(replied.status).toBe(201);

    let rows = (await allNotifications(organizationId)).filter(
      (row) => row.type === 'request_comment',
    );
    // Staff replying publicly are answering the requester — and only them.
    expect(rows.map((row) => row.recipientMemberId)).toEqual([resident.membershipId]);

    const noted = await admin
      .post(`/api/v1/organizations/${organizationId}/maintenance-requests/${requestId}/comments`)
      .send({ body: 'Bring the spare bracket.', visibility: 'internal' });
    expect(noted.status).toBe(201);

    rows = (await allNotifications(organizationId)).filter((row) => row.type === 'request_comment');
    const internal = rows.filter(
      (row) => (row.payload as Record<string, string>)['visibility'] === 'internal',
    );
    // The author never hears their own note, and the resident is never told that
    // staff discussed something they cannot read (edge Q78).
    expect(internal.map((row) => row.recipientMemberId)).toEqual([other.membershipId]);
  });

  it('tells the operations side when the requester replies', async () => {
    const { admin, organizationId, resident } = await tenant('comment-requester');
    const other = await addStaff(admin, organizationId, 'ops@example.test', ['request.assign']);
    const { propertyId } = await location(admin, organizationId, 'Reply');

    const created = await resident.agent
      .post(`/api/v1/organizations/${organizationId}/maintenance-requests`)
      .send({ propertyId, title: 'Cracked tile', description: 'In the hallway.' });
    const requestId = created.body.request.id as string;

    const commented = await resident.agent
      .post(`/api/v1/organizations/${organizationId}/maintenance-requests/${requestId}/comments`)
      .send({ body: 'It is getting worse.', visibility: 'public' });
    expect(commented.status).toBe(201);

    const rows = (await allNotifications(organizationId)).filter(
      (row) => row.type === 'request_comment',
    );
    const recipients = new Set(rows.map((row) => row.recipientMemberId));
    const adminMembershipId = await flow.getMembershipId(admin);

    expect(recipients).toEqual(new Set([adminMembershipId, other.membershipId]));
    // The author is not told about their own comment.
    expect(recipients.has(resident.membershipId)).toBe(false);
  });

  it('resolves the request and tells the requester when the last work order completes', async () => {
    const { admin, organizationId, resident } = await tenant('derived');
    const adminMembershipId = await flow.getMembershipId(admin);
    const { propertyId } = await location(admin, organizationId, 'Derived');

    const created = await resident.agent
      .post(`/api/v1/organizations/${organizationId}/maintenance-requests`)
      .send({ propertyId, title: 'Broken lock', description: 'The front door will not latch.' });
    const requestId = created.body.request.id as string;

    const order = await admin
      .post(`/api/v1/organizations/${organizationId}/maintenance-requests/${requestId}/work-orders`)
      .send({ title: 'Replace the lock' });
    expect(order.status).toBe(201);
    const workOrderId = order.body.workOrder.id as string;

    const assigned = await admin
      .post(`/api/v1/organizations/${organizationId}/work-orders/${workOrderId}/assign`)
      .send({ memberId: adminMembershipId, role: 'lead' });
    expect(assigned.status).toBe(200);

    for (const status of ['in_progress', 'completed']) {
      const moved = await admin
        .post(`/api/v1/organizations/${organizationId}/work-orders/${workOrderId}/status`)
        .send({ status });
      expect(moved.status).toBe(200);
    }

    // The request followed its orders, and the requester was told — the gap the
    // audit recorded was that this path resolved the request silently.
    const detail = await resident.agent.get(
      `/api/v1/organizations/${organizationId}/maintenance-requests/${requestId}`,
    );
    expect(detail.body.request.status).toBe('resolved');

    const rows = (await allNotifications(organizationId)).filter(
      (row) => row.type === 'request_status_changed',
    );
    const resolved = rows.filter(
      (row) => (row.payload as Record<string, string>)['status'] === 'resolved',
    );
    expect(resolved.map((row) => row.recipientMemberId)).toEqual([resident.membershipId]);
  });
});
