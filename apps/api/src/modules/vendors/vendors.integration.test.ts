import { memberRoles, organizationMembers, roles } from '@fixflow/db';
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
import { WorkOrderService } from '../work-orders/service.js';

import { VendorService } from './service.js';

/**
 * Vendors and quotes over HTTP (P10-T4).
 *
 * Three rules are what this file exists to prove, and each one is a decision:
 *
 *  1. **A vendor sees the job, never the resident** (edgeCases Q24). The firm's
 *     projection carries the report's text, the property name, and the unit
 *     label; it carries no requester name or contact details, and an internal
 *     note is unreachable — first as a 404 on the comments endpoint, then as a
 *     string that appears nowhere in the payload.
 *  2. **Approving money is not executing work** (edgeCases Q89). The technician
 *     cannot approve the price; the manager can.
 *  3. **A price always names a work order** (edgeCases Q90, applied to the money
 *     document that exists in this phase). A quote body without `workOrderId` is
 *     a `400`, not a draft nobody can invoice.
 */
const APP_ORIGIN = 'https://app.fixflow.test';

describe('vendors', () => {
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
        maintenance: new MaintenanceService({
          db: tdb.db,
          createLimiter: new RateLimiter(new FakeRedis(), {
            name: 'request.create',
            limit: 50,
            windowMs: 60_000,
          }),
        }),
        workOrders: new WorkOrderService({ db: tdb.db }),
        vendors: new VendorService({ db: tdb.db }),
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

  /** Swaps a fresh member's `resident` role for one of the shipped roles. */
  async function addWithRole(
    admin: Awaited<ReturnType<typeof flow.signIn>>,
    organizationId: string,
    email: string,
    systemKey: string,
  ) {
    const { agent, membershipId } = await flow.addResident(admin, organizationId, email);

    const [role] = await tdb.db
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.tenantId, organizationId), eq(roles.systemKey, systemKey)));
    if (!role) throw new Error(`addWithRole: the tenant has no ${systemKey} role`);

    await tdb.db.delete(memberRoles).where(eq(memberRoles.memberId, membershipId));
    await tdb.db
      .insert(memberRoles)
      .values({ tenantId: organizationId, memberId: membershipId, roleId: role.id });

    const [member] = await tdb.db
      .select({ userId: organizationMembers.userId })
      .from(organizationMembers)
      .where(eq(organizationMembers.id, membershipId));
    if (!member) throw new Error('addWithRole: membership vanished');

    return { agent, membershipId, userId: member.userId };
  }

  /**
   * A tenant with one request, one work order, and one vendor linked to an
   * account of its own — the shape every test below starts from.
   */
  async function tenantWithVendor(label = 'vendors') {
    const admin = await flow.signIn(`${label}-admin@example.test`);
    const organizationId = await flow.createTenant(admin, label);

    const property = await admin
      .post(`/api/v1/organizations/${organizationId}/properties`)
      .send({ name: 'Nile Tower', code: 'NT-1' });
    const building = await admin
      .post(`/api/v1/organizations/${organizationId}/properties/${property.body.id}/buildings`)
      .send({ name: 'Block A' });
    const unit = await admin
      .post(`/api/v1/organizations/${organizationId}/buildings/${building.body.id}/units`)
      .send({ label: 'A-12' });

    const resident = await flow.addResident(
      admin,
      organizationId,
      `${label}-resident@example.test`,
    );
    const created = await resident.agent
      .post(`/api/v1/organizations/${organizationId}/maintenance-requests`)
      .send({
        propertyId: property.body.id,
        unitId: unit.body.id,
        title: 'Water leak under the sink',
        description: 'The pipe under the kitchen sink has been dripping since yesterday.',
      });
    if (created.status !== 201) {
      throw new Error(`tenantWithVendor: request creation answered ${created.status}`);
    }

    const order = await admin
      .post(
        `/api/v1/organizations/${organizationId}/maintenance-requests/${created.body.request.id}/work-orders`,
      )
      .send({ title: 'Replace the valve', tasks: ['Shut the water', 'Replace the washer'] });
    if (order.status !== 201) {
      throw new Error(`tenantWithVendor: work order creation answered ${order.status}`);
    }

    const technician = await addWithRole(
      admin,
      organizationId,
      `${label}-tech@example.test`,
      'technician',
    );
    const manager = await addWithRole(
      admin,
      organizationId,
      `${label}-manager@example.test`,
      'manager',
    );
    const vendorAccount = await addWithRole(
      admin,
      organizationId,
      `${label}-vendor@example.test`,
      'vendor',
    );

    const vendor = await admin.post(`/api/v1/organizations/${organizationId}/vendors`).send({
      name: 'ACME Maintenance',
      contactName: 'Hassan',
      email: 'quotes@acme.example.test',
      phone: '+20 100 000 0000',
      userId: vendorAccount.userId,
    });
    if (vendor.status !== 201) {
      throw new Error(
        `tenantWithVendor: vendor creation answered ${vendor.status} ${JSON.stringify(vendor.body)}`,
      );
    }

    return {
      admin,
      resident: resident.agent,
      technician: technician.agent,
      manager: manager.agent,
      vendorAgent: vendorAccount.agent,
      organizationId,
      requestId: created.body.request.id as string,
      workOrderId: order.body.workOrder.id as string,
      vendorId: vendor.body.vendor.id as string,
    };
  }

  function assignVendor(
    f: Awaited<ReturnType<typeof tenantWithVendor>>,
    vendorId: string,
    workOrderId = f.workOrderId,
  ) {
    return f.admin
      .post(`/api/v1/organizations/${f.organizationId}/work-orders/${workOrderId}/vendor`)
      .send({ vendorId });
  }

  it('gives the firm its job and nothing about the resident', async () => {
    const f = await tenantWithVendor();

    expect((await assignVendor(f, f.vendorId)).status).toBe(201);

    // A note the firm must never read. Posted by the dispatcher: the technician
    // role has no `request.create`, and writing a note is not "working the job".
    const noted = await f.admin
      .post(
        `/api/v1/organizations/${f.organizationId}/maintenance-requests/${f.requestId}/comments`,
      )
      .send({ body: 'العميل غير متعاون — لا تُبلغه بالخصم', visibility: 'internal' });
    expect(noted.status).toBe(201);

    const queue = await f.vendorAgent.get(
      `/api/v1/organizations/${f.organizationId}/vendors/me/work-orders`,
    );
    expect(queue.status).toBe(200);
    expect(queue.body.data).toHaveLength(1);
    expect(queue.body.data[0].requestCode).toBeTruthy();
    expect(queue.body.data[0].openQuoteStatus).toBeNull();

    const detail = await f.vendorAgent.get(
      `/api/v1/organizations/${f.organizationId}/vendors/me/work-orders/${f.workOrderId}`,
    );
    expect(detail.status).toBe(200);

    const job = detail.body.workOrder;
    expect(job.request.propertyName).toBe('Nile Tower');
    expect(job.request.unitLabel).toBe('A-12');
    expect(job.tasks).toHaveLength(2);

    // The boundary, asserted three ways: no key, no value, and no route.
    const serialised = JSON.stringify(detail.body);
    expect(serialised).not.toContain('requesterName');
    expect(serialised).not.toContain('phone');
    expect(serialised).not.toContain('@example.test');
    expect(serialised).not.toContain('العميل غير متعاون');

    const comments = await f.vendorAgent.get(
      `/api/v1/organizations/${f.organizationId}/maintenance-requests/${f.requestId}/comments`,
    );
    expect(comments.status).toBe(404);
  });

  it('lets the firm quote its job, and refuses a second live offer', async () => {
    const f = await tenantWithVendor();
    await assignVendor(f, f.vendorId);

    const drafted = await f.vendorAgent
      .post(`/api/v1/organizations/${f.organizationId}/vendors/me/quotes`)
      .send({ workOrderId: f.workOrderId, amount: '1500.00', note: 'Includes the valve' });
    expect(drafted.status).toBe(201);
    expect(drafted.body.quote.status).toBe('draft');
    expect(drafted.body.quote.amount).toBe('1500.00');
    expect(drafted.body.quote.currency).toBe('EGP');

    const second = await f.vendorAgent
      .post(`/api/v1/organizations/${f.organizationId}/vendors/me/quotes`)
      .send({ workOrderId: f.workOrderId, amount: '1400.00' });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('CONFLICT');

    const submitted = await f.vendorAgent
      .post(
        `/api/v1/organizations/${f.organizationId}/vendors/quotes/${drafted.body.quote.id}/submit`,
      )
      .send({});
    expect(submitted.status).toBe(200);
    expect(submitted.body.quote.status).toBe('submitted');

    const queue = await f.admin.get(
      `/api/v1/organizations/${f.organizationId}/vendors/quotes?status=submitted`,
    );
    expect(queue.status).toBe(200);
    expect(queue.body.data).toHaveLength(1);
    expect(queue.body.data[0].vendorName).toBe('ACME Maintenance');
  });

  it('keeps approval with the manager, not the technician holding the job', async () => {
    const f = await tenantWithVendor();
    await assignVendor(f, f.vendorId);

    const drafted = await f.vendorAgent
      .post(`/api/v1/organizations/${f.organizationId}/vendors/me/quotes`)
      .send({ workOrderId: f.workOrderId, amount: '900.00' });
    const quoteId = drafted.body.quote.id as string;
    await f.vendorAgent
      .post(`/api/v1/organizations/${f.organizationId}/vendors/quotes/${quoteId}/submit`)
      .send({});

    const refused = await f.technician
      .post(`/api/v1/organizations/${f.organizationId}/vendors/quotes/${quoteId}/decision`)
      .send({ decision: 'approve' });
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('FORBIDDEN');

    const approved = await f.manager
      .post(`/api/v1/organizations/${f.organizationId}/vendors/quotes/${quoteId}/decision`)
      .send({ decision: 'approve', note: 'Approved on the phone' });
    expect(approved.status).toBe(200);
    expect(approved.body.quote.status).toBe('approved');
    expect(approved.body.quote.decidedByName).toBeTruthy();

    // A decision is final.
    const again = await f.manager
      .post(`/api/v1/organizations/${f.organizationId}/vendors/quotes/${quoteId}/decision`)
      .send({ decision: 'reject' });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('ILLEGAL_TRANSITION');
  });

  it('refuses a price that names no work order', async () => {
    const f = await tenantWithVendor();

    const onBehalf = await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/vendors/${f.vendorId}/quotes`)
      .send({ amount: '500.00' });
    expect(onBehalf.status).toBe(400);
    expect(onBehalf.body.error.code).toBe('VALIDATION_ERROR');

    const self = await f.vendorAgent
      .post(`/api/v1/organizations/${f.organizationId}/vendors/me/quotes`)
      .send({ amount: '500.00' });
    expect(self.status).toBe(400);

    // A well-formed body naming an unknown order is a 404, not a draft.
    const unknown = await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/vendors/${f.vendorId}/quotes`)
      .send({ workOrderId: '0192f0a0-0000-7000-8000-000000000000', amount: '500.00' });
    expect(unknown.status).toBe(404);
  });

  it('keeps one firm per job and refuses a retired vendor', async () => {
    const f = await tenantWithVendor();

    expect((await assignVendor(f, f.vendorId)).status).toBe(201);
    // The same firm twice is a conflict, not a no-op: the screen asked twice.
    expect((await assignVendor(f, f.vendorId)).status).toBe(409);

    const rival = await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/vendors`)
      .send({ name: 'Rival Fixes' });
    const rivalId = rival.body.vendor.id as string;

    const busy = await assignVendor(f, rivalId);
    expect(busy.status).toBe(409);
    expect(busy.body.error.code).toBe('CONFLICT');

    const ended = await f.admin
      .post(
        `/api/v1/organizations/${f.organizationId}/work-orders/${f.workOrderId}/vendor/unassign`,
      )
      .send({ vendorId: f.vendorId });
    expect(ended.status).toBe(200);
    expect(ended.body.assignment.unassignedAt).not.toBeNull();

    const replaced = await assignVendor(f, rivalId);
    expect(replaced.status).toBe(201);

    const retired = await f.admin
      .patch(`/api/v1/organizations/${f.organizationId}/vendors/${rivalId}`)
      .send({ isActive: false });
    expect(retired.status).toBe(200);
    expect(retired.body.vendor.isActive).toBe(false);

    const second = await f.admin
      .post(
        `/api/v1/organizations/${f.organizationId}/maintenance-requests/${f.requestId}/work-orders`,
      )
      .send({ title: 'Second job' });
    const refused = await assignVendor(f, rivalId, second.body.workOrder.id as string);
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('CONFLICT');
  });

  it('keeps an unlinked account out of the vendor portal', async () => {
    const f = await tenantWithVendor();

    const stranger = await f.manager.get(
      `/api/v1/organizations/${f.organizationId}/vendors/me/work-orders`,
    );
    expect(stranger.status).toBe(403);
    expect(stranger.body.error.code).toBe('FORBIDDEN');

    // And a resident cannot read the vendor list at all.
    const list = await f.resident.get(`/api/v1/organizations/${f.organizationId}/vendors`);
    expect(list.status).toBe(403);
  });
});
