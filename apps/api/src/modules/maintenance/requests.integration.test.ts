import { maintenanceRequests } from '@fixflow/db';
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
import { MembershipService } from '../memberships/service.js';
import { OrganizationService } from '../organizations/service.js';
import { PropertyService } from '../properties/service.js';

import { ActivityService } from './activity.js';
import { CommentService } from './comments.js';
import { MaintenanceService } from './service.js';

/**
 * Requests over HTTP (P5-T3).
 *
 * The assertions are about the four rules in the service, expressed as behaviour:
 * visibility follows permission (a resident sees their own and nobody else's),
 * the status machine guards state changes (cancel/reopen), settled requests are
 * frozen (edits stop at Resolved), and creation is rate-limited per member.
 */
const APP_ORIGIN = 'https://app.fixflow.test';

describe('maintenance requests', () => {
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
    const limiterRedis = new FakeRedis();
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
        maintenance: new MaintenanceService({
          db: tdb.db,
          createLimiter: new RateLimiter(limiterRedis, {
            name: 'request.create',
            limit: 5,
            windowMs: 60_000,
          }),
        }),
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

  /** A tenant, a unit, and a resident who belongs to it. */
  async function tenantWithUnit() {
    const admin = await flow.signIn('requests-admin@example.test');
    const organizationId = await flow.createTenant(admin, 'req-tenant');

    const property = await admin
      .post(`/api/v1/organizations/${organizationId}/properties`)
      .send({ name: 'Request Tower', code: 'RT-1' });
    const building = await admin
      .post(`/api/v1/organizations/${organizationId}/properties/${property.body.id}/buildings`)
      .send({ name: 'Block A' });
    const unit = await admin
      .post(`/api/v1/organizations/${organizationId}/buildings/${building.body.id}/units`)
      .send({ label: 'A-1' });

    const { agent: resident, membershipId } = await flow.addResident(
      admin,
      organizationId,
      'requests-resident@example.test',
    );

    return {
      admin,
      resident,
      residentMembershipId: membershipId,
      organizationId,
      propertyId: property.body.id as string,
      unitId: unit.body.id as string,
    };
  }

  function createRequestBody(
    f: { propertyId: string; unitId: string },
    overrides: Record<string, unknown> = {},
  ) {
    return {
      propertyId: f.propertyId,
      unitId: f.unitId,
      title: 'Water leak under the sink',
      description: 'The pipe under the kitchen sink has been dripping since yesterday.',
      ...overrides,
    };
  }

  it('lets a resident raise a request and see only their own', async () => {
    const f = await tenantWithUnit();

    const created = await f.resident
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
      .send(createRequestBody(f));

    expect(created.status).toBe(201);
    expect(created.body.request.code).toBe('REQ-000001');
    expect(created.body.request.status).toBe('pending');
    expect(created.body.request.requesterMemberId).toBe(f.residentMembershipId);
    expect(created.body.request.requesterName).toBe('User requests-resident@example.test');

    // Their own list: exactly the one they filed.
    const mine = await f.resident.get(
      `/api/v1/organizations/${f.organizationId}/maintenance-requests`,
    );
    expect(mine.status).toBe(200);
    expect(mine.body.data).toHaveLength(1);

    // A second resident must not see it — not in the list, and not by id.
    const { agent: other } = await flow.addResident(
      f.admin,
      f.organizationId,
      'requests-resident-2@example.test',
    );
    const otherList = await other.get(
      `/api/v1/organizations/${f.organizationId}/maintenance-requests`,
    );
    expect(otherList.body.data).toHaveLength(0);

    const peek = await other.get(
      `/api/v1/organizations/${f.organizationId}/maintenance-requests/${created.body.request.id}`,
    );
    expect(peek.status).toBe(404);
    expect(peek.body.error.code).toBe('NOT_FOUND');
  });

  it('takes the priority the category suggests', async () => {
    const f = await tenantWithUnit();

    const category = await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/categories`)
      .send({ nameAr: 'غاز', nameEn: 'Gas', defaultPriority: 'critical' });

    const created = await f.resident
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
      .send(createRequestBody(f, { categoryId: category.body.id }));

    expect(created.status).toBe(201);
    // R4: the category suggests, the manager decides. A resident should not have
    // to judge severity to report a gas smell.
    expect(created.body.request.priority).toBe('critical');

    // Without a category the platform default applies.
    const plain = await f.resident
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
      .send(createRequestBody(f, { title: 'Uncategorised' }));
    expect(plain.body.request.priority).toBe('medium');
  });

  it('shows the whole queue to a caller with request.view_all', async () => {
    const f = await tenantWithUnit();

    await f.resident
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
      .send(createRequestBody(f));

    const all = await f.admin.get(`/api/v1/organizations/${f.organizationId}/maintenance-requests`);
    expect(all.status).toBe(200);
    expect(all.body.data).toHaveLength(1);

    // A `mine=true` filter on the same caller still means "mine", not "all".
    const mine = await f.admin.get(
      `/api/v1/organizations/${f.organizationId}/maintenance-requests?mine=true`,
    );
    expect(mine.body.data).toHaveLength(0);
  });

  it('refuses an edit once the request is resolved', async () => {
    const f = await tenantWithUnit();
    const created = await f.resident
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
      .send(createRequestBody(f));

    // Move it to `resolved` directly: the resolve transition belongs to P6's work
    // orders, and this test is about the edit rule, not about how it got there.
    await tdb.db
      .update(maintenanceRequests)
      .set({ status: 'resolved', resolvedAt: new Date() })
      .where(eq(maintenanceRequests.id, created.body.request.id));

    const refused = await f.resident
      .patch(
        `/api/v1/organizations/${f.organizationId}/maintenance-requests/${created.body.request.id}`,
      )
      .send({ title: 'Rewritten after the fact' });

    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('ILLEGAL_TRANSITION');
  });

  it('records an edit as before/after and bumps the version', async () => {
    const f = await tenantWithUnit();
    const created = await f.resident
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
      .send(createRequestBody(f));

    const edited = await f.resident
      .patch(
        `/api/v1/organizations/${f.organizationId}/maintenance-requests/${created.body.request.id}`,
      )
      .send({ description: 'It is now flowing, not just dripping.', version: 1 });

    expect(edited.status).toBe(200);
    expect(edited.body.request.version).toBe(2);
    expect(edited.body.request.description).toBe('It is now flowing, not just dripping.');

    // The stale version is refused rather than silently overwriting.
    const stale = await f.resident
      .patch(
        `/api/v1/organizations/${f.organizationId}/maintenance-requests/${created.body.request.id}`,
      )
      .send({ title: 'Older tab wins', version: 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('STALE_VERSION');
  });

  it('refuses a cancel with a reason outside the fixed list', async () => {
    const f = await tenantWithUnit();
    const created = await f.resident
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
      .send(createRequestBody(f));

    const refused = await f.resident
      .post(
        `/api/v1/organizations/${f.organizationId}/maintenance-requests/${created.body.request.id}/cancel`,
      )
      .send({ reason: 'because I said so' });

    expect(refused.status).toBe(400);
    expect(refused.body.error.code).toBe('VALIDATION_ERROR');

    const cancelled = await f.resident
      .post(
        `/api/v1/organizations/${f.organizationId}/maintenance-requests/${created.body.request.id}/cancel`,
      )
      .send({ reason: 'no_longer_needed' });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.request.status).toBe('cancelled');
    expect(cancelled.body.request.cancelledReason).toBe('no_longer_needed');

    // A cancelled request is final: it cannot be cancelled twice or reopened.
    const again = await f.resident
      .post(
        `/api/v1/organizations/${f.organizationId}/maintenance-requests/${created.body.request.id}/cancel`,
      )
      .send({ reason: 'duplicate' });
    expect(again.status).toBe(409);
  });

  it('reopens inside the window and refuses outside it', async () => {
    const f = await tenantWithUnit();
    const created = await f.resident
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
      .send(createRequestBody(f));
    const requestId = created.body.request.id as string;

    // Closed yesterday: inside the 7-day window.
    await tdb.db
      .update(maintenanceRequests)
      .set({ status: 'closed', closedAt: new Date(Date.now() - 86_400_000) })
      .where(eq(maintenanceRequests.id, requestId));

    const reopened = await f.resident
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests/${requestId}/reopen`)
      .send({ reason: 'The leak came back.' });

    expect(reopened.status).toBe(200);
    expect(reopened.body.request.status).toBe('in_progress');
    expect(reopened.body.request.reopenCount).toBe(1);
    expect(reopened.body.request.closedAt).toBeNull();

    // Closed eight days ago: outside the window, and the error names the rule.
    await tdb.db
      .update(maintenanceRequests)
      .set({ status: 'closed', closedAt: new Date(Date.now() - 8 * 86_400_000) })
      .where(eq(maintenanceRequests.id, requestId));

    const tooLate = await f.resident
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests/${requestId}/reopen`)
      .send({ reason: 'Still broken.' });

    expect(tooLate.status).toBe(409);
    expect(tooLate.body.error.code).toBe('REOPEN_WINDOW_EXPIRED');
  });

  it('limits one member to five requests a minute', async () => {
    const f = await tenantWithUnit();

    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const created = await f.resident
        .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
        .send(createRequestBody(f, { title: `Leak ${attempt}` }));
      expect(created.status).toBe(201);
    }

    const sixth = await f.resident
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
      .send(createRequestBody(f, { title: 'Leak 6' }));

    expect(sixth.status).toBe(429);
    expect(sixth.body.error.code).toBe('RATE_LIMITED');

    // The admin is a different member with their own budget.
    const adminCreate = await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
      .send(createRequestBody(f, { title: 'Admin filing one' }));
    expect(adminCreate.status).toBe(201);
  });

  /**
   * Edge Q31, the test P4-T1 deferred to P5 because the table it needed did not
   * exist yet (P4-T1 "As built": *"the plan's fourth test ... needs
   * `maintenance_requests` (P5) and lands there"*). Never collected until now.
   *
   * The rule: deleting a property soft-deletes **only the property**. Its requests
   * keep their `propertyId` and stay readable, because a request is a record of
   * something that happened — a resident who reported a leak last month should
   * still be able to open it after the lease ends. A cascading delete would erase
   * history that an audit or a dispute depends on.
   */
  it('soft-deletes only the property, leaving its open requests readable', async () => {
    const f = await tenantWithUnit();

    const created = await f.resident
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
      .send(createRequestBody(f));
    expect(created.status).toBe(201);
    const requestId = created.body.request.id as string;

    const removed = await f.admin.delete(
      `/api/v1/organizations/${f.organizationId}/properties/${f.propertyId}`,
    );
    expect(removed.status).toBe(204);

    // The property is gone from the live list...
    const properties = await f.admin.get(`/api/v1/organizations/${f.organizationId}/properties`);
    expect(properties.body.data).toHaveLength(0);

    // ...but the request still opens, still names the property, keeps its status.
    const still = await f.admin.get(
      `/api/v1/organizations/${f.organizationId}/maintenance-requests/${requestId}`,
    );
    expect(still.status).toBe(200);
    expect(still.body.request.propertyId).toBe(f.propertyId);
    expect(still.body.request.status).toBe(created.body.request.status);

    // And the requester can still read what they filed.
    const own = await f.resident.get(
      `/api/v1/organizations/${f.organizationId}/maintenance-requests/${requestId}`,
    );
    expect(own.status).toBe(200);

    // The request row itself is untouched: the soft delete reached one table only.
    const [row] = await tdb.db
      .select({ deletedAt: maintenanceRequests.deletedAt })
      .from(maintenanceRequests)
      .where(eq(maintenanceRequests.id, requestId));
    expect(row?.deletedAt).toBeNull();
  });

  /**
   * Edge Q33: a manager opens a request on a unit **nobody lives in**.
   *
   * The permission is `request.create_on_behalf`. Without naming a requester the
   * manager would become the requester of their own complaint — it would appear
   * under their "my requests" and credit them for reporting a leak they were sent
   * to inspect. `source` records that a colleague filed it, so the two facts
   * (who it is for, who wrote it) are both recoverable.
   */
  it('files on behalf of another member when the caller may, and marks the source', async () => {
    const f = await tenantWithUnit();

    const created = await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
      .send(
        createRequestBody(f, {
          title: 'Leak in an empty flat',
          requesterMemberId: f.residentMembershipId,
        }),
      );

    expect(created.status).toBe(201);
    expect(created.body.request.requesterMemberId).toBe(f.residentMembershipId);
    expect(created.body.request.source).toBe('staff');

    // It is the *resident's* request now: it appears in their list, not the admin's
    // "mine" filter.
    const residentMine = await f.resident.get(
      `/api/v1/organizations/${f.organizationId}/maintenance-requests?mine=true`,
    );
    expect(residentMine.body.data).toHaveLength(1);

    const adminMine = await f.admin.get(
      `/api/v1/organizations/${f.organizationId}/maintenance-requests?mine=true`,
    );
    expect(adminMine.body.data).toHaveLength(0);
  });

  it('refuses an on-behalf request from a caller without the permission', async () => {
    const f = await tenantWithUnit();

    // A second resident, so the first can try to file on *somebody else's* behalf.
    const { membershipId: secondResidentId } = await flow.addResident(
      f.admin,
      f.organizationId,
      'requests-resident-b@example.test',
    );

    // The resident has `request.create` but not `request.create_on_behalf`. A
    // silently ignored field would ship a control that looks like it works.
    const refused = await f.resident
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
      .send(createRequestBody(f, { requesterMemberId: secondResidentId }));

    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('FORBIDDEN');
    expect(refused.body.error.details[0].path).toBe('requesterMemberId');

    // Filing for themselves is still fine: the permission guards naming somebody
    // else, not the act of creating.
    const own = await f.resident
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
      .send(createRequestBody(f));
    expect(own.status).toBe(201);
    expect(own.body.request.source).toBe('web');
  });

  it('answers 404 when the named requester belongs to another tenant', async () => {
    const f = await tenantWithUnit();

    // A second tenant with its own resident.
    const otherAdmin = await flow.signIn('other-admin@example.test');
    const otherOrg = await flow.createTenant(otherAdmin, 'req-other');
    const { membershipId: foreignMembershipId } = await flow.addResident(
      otherAdmin,
      otherOrg,
      'other-resident@example.test',
    );

    // 404, not 400: answering "that id exists but not here" would turn this route
    // into a way to enumerate other tenants' members.
    const refused = await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
      .send(createRequestBody(f, { requesterMemberId: foreignMembershipId }));

    expect(refused.status).toBe(404);
    expect(refused.body.error.code).toBe('NOT_FOUND');
  });

  it('answers 404 for a request in another tenant', async () => {
    const f = await tenantWithUnit();
    const created = await f.resident
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
      .send(createRequestBody(f));

    const otherAdmin = await flow.signIn('requests-other@example.test');
    const otherOrg = await flow.createTenant(otherAdmin, 'req-other');

    const peek = await otherAdmin.get(
      `/api/v1/organizations/${otherOrg}/maintenance-requests/${created.body.request.id}`,
    );
    expect(peek.status).toBe(404);
  });

  it('moves a request along the status table, and refuses the moves the table lacks', async () => {
    const f = await tenantWithUnit();
    const created = await f.resident
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
      .send(createRequestBody(f));
    const requestId = created.body.request.id as string;
    const statusUrl = `/api/v1/organizations/${f.organizationId}/maintenance-requests/${requestId}/status`;

    // A dispatcher triages: pending → assigned is an edge in the machine.
    const assigned = await f.admin.post(statusUrl).send({ status: 'assigned', version: 1 });
    expect(assigned.status).toBe(200);
    expect(assigned.body.request.status).toBe('assigned');
    expect(assigned.body.request.version).toBe(2);

    // pending → resolved is not an edge: the work has not happened, so the jump is
    // refused rather than silently producing a "resolved" request.
    const jump = await f.admin.post(statusUrl).send({ status: 'resolved', version: 2 });
    expect(jump.status).toBe(409);
    expect(jump.body.error.code).toBe('ILLEGAL_TRANSITION');

    // Two dispatchers, one row: the stale version loses and names the current one.
    const stale = await f.admin.post(statusUrl).send({ status: 'in_progress', version: 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('STALE_VERSION');

    // The move is on the timeline, not only in the row.
    const activity = await f.admin.get(
      `/api/v1/organizations/${f.organizationId}/maintenance-requests/${requestId}/activity`,
    );
    expect(activity.status).toBe(200);
    expect(
      activity.body.data.some(
        (event: { type: string; data: { to?: string } }) =>
          event.type === 'status_changed' && event.data.to === 'assigned',
      ),
    ).toBe(true);
  });

  it('refuses a status move from a caller without dispatch authority', async () => {
    const f = await tenantWithUnit();
    const created = await f.resident
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
      .send(createRequestBody(f));
    const requestId = created.body.request.id as string;

    // A resident files requests; deciding that work is assigned is dispatch.
    const refused = await f.resident
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests/${requestId}/status`)
      .send({ status: 'assigned', version: 1 });

    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('FORBIDDEN');
  });
});
