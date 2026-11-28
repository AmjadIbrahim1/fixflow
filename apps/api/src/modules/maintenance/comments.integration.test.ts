import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp } from '../../../test/helpers/app.js';
import { startTestDatabase, type TestDatabase } from '../../../test/helpers/database.js';
import { FakeRedis } from '../../../test/helpers/fake-redis.js';
import { createTenantFlow } from '../../../test/helpers/tenant-flow.js';
import { InMemoryEmailQueue } from '../../lib/email-queue.js';
import { AuthService } from '../auth/service.js';
import { SessionCookie } from '../auth/session-cookie.js';
import { SessionStore } from '../auth/session-store.js';
import { MembershipService } from '../memberships/service.js';
import { OrganizationService } from '../organizations/service.js';
import { PropertyService } from '../properties/service.js';

import { ActivityService } from './activity.js';
import { CommentService } from './comments.js';
import { MaintenanceService } from './service.js';

/**
 * Comments and the timeline (P5-T5).
 *
 * The rule being defended is the one that would be a product incident if it broke:
 * an internal note must never reach the person the request belongs to — not in the
 * comment list, not in the timeline, not as a hint that one exists. The tests
 * therefore check the *absence* three ways, and check that staff still see it.
 */
const APP_ORIGIN = 'https://app.fixflow.test';

describe('comments and activity', () => {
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
        maintenance: new MaintenanceService({ db: tdb.db }),
        comments: new CommentService({ db: tdb.db }),
        activity: new ActivityService({ db: tdb.db }),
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

  async function residentRequest() {
    const admin = await flow.signIn('comments-admin@example.test');
    const organizationId = await flow.createTenant(admin, 'comments-tenant');

    const property = await admin
      .post(`/api/v1/organizations/${organizationId}/properties`)
      .send({ name: 'Comment Tower', code: 'CT-1' });

    const { agent: resident } = await flow.addResident(
      admin,
      organizationId,
      'comments-resident@example.test',
    );

    const created = await resident
      .post(`/api/v1/organizations/${organizationId}/maintenance-requests`)
      .send({
        propertyId: property.body.id,
        title: 'Broken window',
        description: 'The living room window does not close.',
      });

    return { admin, resident, organizationId, requestId: created.body.request.id as string };
  }

  it('writes exactly one timeline event per mutation', async () => {
    const f = await residentRequest();

    const afterCreate = await f.resident.get(
      `/api/v1/organizations/${f.organizationId}/maintenance-requests/${f.requestId}/activity`,
    );
    expect(afterCreate.body.data).toHaveLength(1);
    expect(afterCreate.body.data[0].type).toBe('created');
    expect(afterCreate.body.data[0].actorName).toBe('User comments-resident@example.test');

    await f.resident
      .patch(`/api/v1/organizations/${f.organizationId}/maintenance-requests/${f.requestId}`)
      .send({ description: 'It now also leaks.' });

    await f.resident
      .post(
        `/api/v1/organizations/${f.organizationId}/maintenance-requests/${f.requestId}/comments`,
      )
      .send({ body: 'Any news?' });

    const after = await f.resident.get(
      `/api/v1/organizations/${f.organizationId}/maintenance-requests/${f.requestId}/activity`,
    );
    expect(after.body.data).toHaveLength(3);
    expect(after.body.data.map((event: { type: string }) => event.type)).toEqual([
      'comment',
      'updated',
      'created',
    ]);

    // The edit's event carries the before/after, which is what makes the timeline
    // useful rather than decorative.
    const update = after.body.data.find((event: { type: string }) => event.type === 'updated');
    expect(update.data.changes.description.from).toBe('The living room window does not close.');
  });

  it('never lets a resident see an internal note — in the thread or the timeline', async () => {
    const f = await residentRequest();

    const internal = await f.admin
      .post(
        `/api/v1/organizations/${f.organizationId}/maintenance-requests/${f.requestId}/comments`,
      )
      .send({
        body: 'Vendor quote expected Thursday; do not promise a date.',
        visibility: 'internal',
      });
    expect(internal.status).toBe(201);

    await f.resident
      .post(
        `/api/v1/organizations/${f.organizationId}/maintenance-requests/${f.requestId}/comments`,
      )
      .send({ body: 'Thank you.' });

    const residentComments = await f.resident.get(
      `/api/v1/organizations/${f.organizationId}/maintenance-requests/${f.requestId}/comments`,
    );
    expect(residentComments.body.data).toHaveLength(1);
    expect(residentComments.body.data[0].body).toBe('Thank you.');

    const residentActivity = await f.resident.get(
      `/api/v1/organizations/${f.organizationId}/maintenance-requests/${f.requestId}/activity`,
    );
    // Three events exist (created, internal comment, public comment); the resident
    // sees two, and the missing one is not even announced as "internal note added".
    expect(residentActivity.body.data).toHaveLength(2);
    expect(
      residentActivity.body.data.some(
        (event: { data: Record<string, unknown> }) => event.data['visibility'] === 'internal',
      ),
    ).toBe(false);
  });

  it('shows staff both notes, and refuses an internal note from a resident', async () => {
    const f = await residentRequest();

    await f.admin
      .post(
        `/api/v1/organizations/${f.organizationId}/maintenance-requests/${f.requestId}/comments`,
      )
      .send({ body: 'Internal: waiting on parts.', visibility: 'internal' });
    await f.resident
      .post(
        `/api/v1/organizations/${f.organizationId}/maintenance-requests/${f.requestId}/comments`,
      )
      .send({ body: 'Public reply.' });

    const staffView = await f.admin.get(
      `/api/v1/organizations/${f.organizationId}/maintenance-requests/${f.requestId}/comments`,
    );
    expect(staffView.body.data).toHaveLength(2);

    const staffActivity = await f.admin.get(
      `/api/v1/organizations/${f.organizationId}/maintenance-requests/${f.requestId}/activity`,
    );
    expect(staffActivity.body.data).toHaveLength(3);
    expect(
      staffActivity.body.data.some(
        (event: { data: Record<string, unknown> }) => event.data['visibility'] === 'internal',
      ),
    ).toBe(true);

    // A resident may not write one: the flag would let them address staff privately
    // on a thread they do not own.
    const refused = await f.resident
      .post(
        `/api/v1/organizations/${f.organizationId}/maintenance-requests/${f.requestId}/comments`,
      )
      .send({ body: 'Psst.', visibility: 'internal' });
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('FORBIDDEN');
  });

  it('orders the timeline newest first and pages it without repeats', async () => {
    const f = await residentRequest();

    for (const body of ['One', 'Two', 'Three']) {
      await f.resident
        .post(
          `/api/v1/organizations/${f.organizationId}/maintenance-requests/${f.requestId}/comments`,
        )
        .send({ body });
    }

    const firstPage = await f.resident.get(
      `/api/v1/organizations/${f.organizationId}/maintenance-requests/${f.requestId}/activity?limit=2`,
    );
    expect(firstPage.body.data).toHaveLength(2);
    expect(typeof firstPage.body.nextCursor).toBe('string');

    const secondPage = await f.resident.get(
      `/api/v1/organizations/${f.organizationId}/maintenance-requests/${f.requestId}/activity?limit=2&cursor=${encodeURIComponent(firstPage.body.nextCursor)}`,
    );

    const firstIds = firstPage.body.data.map((event: { id: string }) => event.id);
    const secondIds = secondPage.body.data.map((event: { id: string }) => event.id);
    expect(secondIds.some((id: string) => firstIds.includes(id))).toBe(false);

    // Newest first: the last comment written is the first event on page one.
    expect(firstPage.body.data[0].type).toBe('comment');
    expect(firstPage.body.data[0].data.visibility).toBe('public');
  });
});
