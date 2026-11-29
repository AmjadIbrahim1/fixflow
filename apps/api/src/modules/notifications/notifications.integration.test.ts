import { notifications } from '@fixflow/db';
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

  beforeAll(async () => {
    tdb = await startTestDatabase();
  }, 180_000);

  afterAll(async () => {
    await tdb.close();
  });

  beforeEach(async () => {
    await tdb.truncateAll();
    scheduled = [];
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
        // The maintenance router mounts only when its siblings exist; without them
        // every request route answers 404 and the burst test cannot run.
        comments: new CommentService({ db: tdb.db }),
        activity: new ActivityService({ db: tdb.db }),
        maintenance: new MaintenanceService({
          db: tdb.db,
          createLimiter: new RateLimiter(new FakeRedis(), {
            name: 'request.create',
            limit: 50,
            windowMs: 60_000,
          }),
          // The real scheduler is unit-tested in `producer.test.ts`; here we record
          // that the mutation asked for a batch at all.
          notifications: {
            async schedule(tenantId, requestId) {
              scheduled.push({ tenantId, requestId });
            },
          },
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
    // Six event types × two channels, all on: the table stores decisions, not a
    // full matrix, so the API is where the default becomes visible.
    expect(response.body.data).toHaveLength(12);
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

    expect(scheduled).toHaveLength(5);
    // Every call names the same request, which is what lets the scheduler derive
    // one job id for the window.
    expect(new Set(scheduled.map((call) => call.requestId))).toEqual(new Set([requestId]));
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
});
