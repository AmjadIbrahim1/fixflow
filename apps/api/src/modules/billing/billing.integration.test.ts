import { invoices, memberRoles, roles } from '@fixflow/db';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp } from '../../../test/helpers/app.js';
import { startTestDatabase, type TestDatabase } from '../../../test/helpers/database.js';
import { FakeRedis } from '../../../test/helpers/fake-redis.js';
import { createTenantFlow } from '../../../test/helpers/tenant-flow.js';
import { InMemoryEmailQueue } from '../../lib/email-queue.js';
import { RateLimiter } from '../../lib/rate-limiter.js';
import { InMemoryStorageDriver } from '../../lib/storage.js';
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
import { VendorService } from '../vendors/service.js';
import { WorkOrderService } from '../work-orders/service.js';

import { BillingService } from './service.js';

/**
 * Billing over HTTP (P11-T2), with the four instruction-file rules on the wire.
 *
 * The renderer is a recorder, not Chromium: the assertion that matters is *what*
 * HTML was rendered and *how many times*, not whether a browser exists in CI.
 * The storage driver is in memory, so a snapshot can be followed from the issue
 * route to the download route without touching a filesystem.
 */
const APP_ORIGIN = 'https://app.fixflow.test';

class RecordingRenderer {
  readonly documents: string[] = [];
  bytes = new TextEncoder().encode('%PDF-1.4\nfake invoice');
  failNext = false;

  async render(html: string): Promise<Uint8Array> {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('the browser refused to render');
    }
    this.documents.push(html);
    return this.bytes;
  }

  async close(): Promise<void> {}
}

describe('billing', () => {
  let tdb: TestDatabase;
  let emailQueue: InMemoryEmailQueue;
  let app: ReturnType<typeof createTestApp>;
  let flow: ReturnType<typeof createTenantFlow>;
  let renderer: RecordingRenderer;
  let storage: InMemoryStorageDriver;

  beforeAll(async () => {
    tdb = await startTestDatabase();
  }, 180_000);

  afterAll(async () => {
    await tdb.close();
  });

  beforeEach(async () => {
    await tdb.truncateAll();
    emailQueue = new InMemoryEmailQueue();
    renderer = new RecordingRenderer();
    storage = new InMemoryStorageDriver();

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
        billing: new BillingService({
          db: tdb.db,
          renderer,
          storage,
          now: () => new Date('2026-12-03T10:00:00.000Z'),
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

    return { agent, membershipId };
  }

  /** A tenant, a completed work order, an admin, and a resident. */
  async function tenantWithCompletedJob(label = 'billing') {
    const admin = await flow.signIn(`${label}-admin@example.test`);
    const organizationId = await flow.createTenant(admin, label);
    const adminMembershipId = await flow.getMembershipId(admin);

    const property = await admin
      .post(`/api/v1/organizations/${organizationId}/properties`)
      .send({ name: 'Nile Tower', code: 'NT-1' });
    const resident = await flow.addResident(
      admin,
      organizationId,
      `${label}-resident@example.test`,
    );
    const created = await resident.agent
      .post(`/api/v1/organizations/${organizationId}/maintenance-requests`)
      .send({
        propertyId: property.body.id,
        title: 'Water leak under the sink',
        description: 'The pipe under the kitchen sink has been dripping since yesterday.',
      });
    if (created.status !== 201) {
      throw new Error(`tenantWithCompletedJob: request creation answered ${created.status}`);
    }

    const order = await admin
      .post(
        `/api/v1/organizations/${organizationId}/maintenance-requests/${created.body.request.id}/work-orders`,
      )
      .send({ title: 'Replace the valve' });
    if (order.status !== 201) {
      throw new Error(`tenantWithCompletedJob: work order creation answered ${order.status}`);
    }

    await tdb.pool.query(
      `update "work_orders" set "status" = 'completed', "completed_at" = now() where "id" = $1`,
      [order.body.workOrder.id],
    );

    return {
      admin,
      resident: resident.agent,
      organizationId,
      adminMembershipId,
      requestId: created.body.request.id as string,
      workOrderId: order.body.workOrder.id as string,
    };
  }

  function createInvoice(
    f: Awaited<ReturnType<typeof tenantWithCompletedJob>>,
    overrides: Record<string, unknown> = {},
  ) {
    return f.admin.post(`/api/v1/organizations/${f.organizationId}/invoices`).send({
      workOrderId: f.workOrderId,
      taxRateBasisPoints: 1400,
      lines: [
        { description: 'Labour', amount: '100.00' },
        { description: 'Parts', amount: '50.05' },
      ],
      ...overrides,
    });
  }

  it('issues once, stores one PDF snapshot, and serves those same bytes afterwards', async () => {
    const f = await tenantWithCompletedJob();
    const created = await createInvoice(f);
    expect(created.status).toBe(201);
    expect(created.body.invoice.invoiceNumber).toBe('INV-000001');
    expect(created.body.invoice.total).toBe('171.06');

    const issued = await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/invoices/${created.body.invoice.id}/issue`)
      .send({ version: 1, lang: 'ar' });
    expect(issued.status).toBe(200);
    expect(issued.body.invoice.status).toBe('issued');
    expect(renderer.documents).toHaveLength(1);
    expect(renderer.documents[0]).toContain('INV-000001');
    expect(renderer.documents[0]).toContain('171.06 EGP');
    // Q109: the document must describe the invoice it is, not the draft row it
    // was rendered from. A snapshot that says Draft is immutable and wrong.
    expect(renderer.documents[0]).toContain('صادرة');
    expect(renderer.documents[0]).not.toContain('مسودة');
    expect(renderer.documents[0]).not.toContain('لم تُصدر بعد');

    const again = await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/invoices/${created.body.invoice.id}/issue`)
      .send({ version: 2 });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('INVOICE_ALREADY_ISSUED');

    const [row] = await tdb.db
      .select({ key: invoices.issuedPdfKey, hash: invoices.issuedPdfHash })
      .from(invoices)
      .where(eq(invoices.id, created.body.invoice.id));
    expect(row?.key).toBeTruthy();
    expect(row?.hash).toHaveLength(64);
    expect(await storage.exists(row?.key ?? '')).toBe(true);

    const download = await f.admin.get(
      `/api/v1/organizations/${f.organizationId}/invoices/${created.body.invoice.id}/pdf`,
    );
    expect(download.status).toBe(200);
    expect(download.headers['content-type']).toContain('application/pdf');
    expect(Buffer.from(download.body).equals(Buffer.from(renderer.bytes))).toBe(true);

    // Voiding does not touch the document, and the owner can still read it.
    const voided = await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/invoices/${created.body.invoice.id}/void`)
      .send({ version: 2, reason: 'wrong customer' });
    expect(voided.status).toBe(200);

    const afterVoid = await f.admin.get(
      `/api/v1/organizations/${f.organizationId}/invoices/${created.body.invoice.id}/pdf`,
    );
    expect(afterVoid.status).toBe(200);
    expect(Buffer.from(afterVoid.body).equals(Buffer.from(renderer.bytes))).toBe(true);
    expect(renderer.documents).toHaveLength(1);
  });

  it('leaves a draft retryable when rendering the PDF fails', async () => {
    const f = await tenantWithCompletedJob('billing-render-fail');
    const created = await createInvoice(f);
    const invoiceId = created.body.invoice.id as string;

    renderer.failNext = true;
    const failed = await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/invoices/${invoiceId}/issue`)
      .send({ version: 1 });
    expect(failed.status).toBe(500);

    const [row] = await tdb.db
      .select({ status: invoices.status, key: invoices.issuedPdfKey })
      .from(invoices)
      .where(eq(invoices.id, invoiceId));
    expect(row?.status).toBe('draft');
    expect(row?.key).toBeNull();
    expect(storage.keys()).toEqual([]);

    // The same draft is safe to retry; the deterministic key is only written on
    // the successful attempt.
    const retried = await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/invoices/${invoiceId}/issue`)
      .send({ version: 1 });
    expect(retried.status).toBe(200);
    expect(retried.body.invoice.status).toBe('issued');
    expect(storage.keys()).toHaveLength(1);
  });

  it('leaves a draft retryable when the object store refuses the upload', async () => {
    const f = await tenantWithCompletedJob('billing-upload-fail');
    const created = await createInvoice(f);
    const invoiceId = created.body.invoice.id as string;

    const put = storage.put.bind(storage);
    let failUpload = true;
    storage.put = async (key, bytes) => {
      if (failUpload) {
        failUpload = false;
        throw new Error('object storage unavailable');
      }
      await put(key, bytes);
    };

    const failed = await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/invoices/${invoiceId}/issue`)
      .send({ version: 1 });
    expect(failed.status).toBe(500);

    const [row] = await tdb.db
      .select({ status: invoices.status, key: invoices.issuedPdfKey })
      .from(invoices)
      .where(eq(invoices.id, invoiceId));
    expect(row?.status).toBe('draft');
    expect(row?.key).toBeNull();
    expect(storage.keys()).toEqual([]);

    const retried = await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/invoices/${invoiceId}/issue`)
      .send({ version: 1 });
    expect(retried.status).toBe(200);
    expect(storage.keys()).toHaveLength(1);
  });

  it('rolls back the issue status and removes the stored PDF when the update fails', async () => {
    const f = await tenantWithCompletedJob('billing-db-fail');
    const created = await createInvoice(f);
    const invoiceId = created.body.invoice.id as string;

    await tdb.pool.query(`
      create or replace function fail_issue_update() returns trigger language plpgsql as $$
      begin
        raise exception 'forced invoice update failure';
      end
      $$;
      create trigger fail_issue_update before update on invoices
        for each row when (new.status = 'issued') execute function fail_issue_update();
    `);

    try {
      const failed = await f.admin
        .post(`/api/v1/organizations/${f.organizationId}/invoices/${invoiceId}/issue`)
        .send({ version: 1 });
      expect(failed.status).toBe(500);

      const [row] = await tdb.db
        .select({ status: invoices.status, key: invoices.issuedPdfKey })
        .from(invoices)
        .where(eq(invoices.id, invoiceId));
      expect(row?.status).toBe('draft');
      expect(row?.key).toBeNull();
      expect(storage.keys()).toEqual([]);
    } finally {
      await tdb.pool.query(
        'drop trigger if exists fail_issue_update on invoices; drop function if exists fail_issue_update();',
      );
    }

    const retried = await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/invoices/${invoiceId}/issue`)
      .send({ version: 1 });
    expect(retried.status).toBe(200);
    expect(retried.body.invoice.status).toBe('issued');
  });

  it('records who took each payment, refuses an overpayment, and derives paid', async () => {
    const f = await tenantWithCompletedJob();
    const created = await createInvoice(f, {
      taxRateBasisPoints: 1400,
      lines: [{ description: 'Repair', amount: '100.00' }],
    });
    await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/invoices/${created.body.invoice.id}/issue`)
      .send({ version: 1 });

    const first = await f.admin
      .post(
        `/api/v1/organizations/${f.organizationId}/invoices/${created.body.invoice.id}/payments`,
      )
      .send({
        amount: '50.00',
        method: 'bank_transfer',
        reference: 'TRX-0001',
        receivedAt: '2026-12-03T09:00:00.000Z',
      });
    expect(first.status).toBe(201);
    expect(first.body.invoice.status).toBe('partially_paid');
    expect(first.body.invoice.balance).toBe('64.00');
    expect(first.body.payment.recordedByMemberId).toBe(f.adminMembershipId);
    expect(first.body.payment.reference).toBe('TRX-0001');
    expect(first.body.payment.receivedAt).toBe('2026-12-03T09:00:00.000Z');

    const over = await f.admin
      .post(
        `/api/v1/organizations/${f.organizationId}/invoices/${created.body.invoice.id}/payments`,
      )
      .send({ amount: '64.01', method: 'cash' });
    expect(over.status).toBe(400);
    expect(over.body.error.code).toBe('PAYMENT_EXCEEDS_BALANCE');

    const rest = await f.admin
      .post(
        `/api/v1/organizations/${f.organizationId}/invoices/${created.body.invoice.id}/payments`,
      )
      .send({ amount: '64.00', method: 'cash' });
    expect(rest.status).toBe(201);
    expect(rest.body.invoice.status).toBe('paid');
    expect(rest.body.invoice.balance).toBe('0.00');

    const afterPaid = await f.admin
      .post(
        `/api/v1/organizations/${f.organizationId}/invoices/${created.body.invoice.id}/payments`,
      )
      .send({ amount: '1.00', method: 'cash' });
    expect(afterPaid.status).toBe(409);
  });

  it('refuses zero and negative payments with a validation error, never a 500', async () => {
    const f = await tenantWithCompletedJob();
    const created = await createInvoice(f, {
      taxRateBasisPoints: 0,
      lines: [{ description: 'Repair', amount: '100.00' }],
    });
    const invoiceId = created.body.invoice.id as string;
    await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/invoices/${invoiceId}/issue`)
      .send({ version: 1 });

    for (const amount of ['0', '0.00', '00.00', '-1.00']) {
      const refused = await f.admin
        .post(`/api/v1/organizations/${f.organizationId}/invoices/${invoiceId}/payments`)
        .send({ amount, method: 'cash' });

      expect(refused.status, amount).toBe(400);
      expect(refused.body.error.code, amount).toBe('VALIDATION_ERROR');
    }

    // Nothing was written and the invoice is still payable in full.
    const detail = await f.admin.get(
      `/api/v1/organizations/${f.organizationId}/invoices/${invoiceId}`,
    );
    expect(detail.body.invoice.payments).toHaveLength(0);
    expect(detail.body.invoice.balance).toBe('100.00');

    const paid = await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/invoices/${invoiceId}/payments`)
      .send({ amount: '100.00', method: 'cash' });
    expect(paid.status).toBe(201);
    expect(paid.body.invoice.status).toBe('paid');
  });

  it('serializes two concurrent payments so only the one that fits is accepted', async () => {
    const f = await tenantWithCompletedJob('billing-race');
    const created = await createInvoice(f, {
      taxRateBasisPoints: 0,
      lines: [{ description: 'Repair', amount: '100.00' }],
    });
    const invoiceId = created.body.invoice.id as string;
    await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/invoices/${invoiceId}/issue`)
      .send({ version: 1 });

    const pay = (amount: string) =>
      f.admin
        .post(`/api/v1/organizations/${f.organizationId}/invoices/${invoiceId}/payments`)
        .send({ amount, method: 'cash' });

    const results = await Promise.all([pay('60.00'), pay('60.00')]);
    const statuses = results.map((result) => result.status).sort();
    expect(statuses).toEqual([201, 400]);

    const refused = results.find((result) => result.status === 400);
    expect(refused?.body.error.code).toBe('PAYMENT_EXCEEDS_BALANCE');

    const detail = await f.admin.get(
      `/api/v1/organizations/${f.organizationId}/invoices/${invoiceId}`,
    );
    expect(detail.body.invoice.payments).toHaveLength(1);
    expect(detail.body.invoice.status).toBe('partially_paid');
    expect(detail.body.invoice.balance).toBe('40.00');
  });

  it('accepts two concurrent split payments that together settle the invoice', async () => {
    const f = await tenantWithCompletedJob('billing-split');
    const created = await createInvoice(f, {
      taxRateBasisPoints: 0,
      lines: [{ description: 'Repair', amount: '100.00' }],
    });
    const invoiceId = created.body.invoice.id as string;
    await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/invoices/${invoiceId}/issue`)
      .send({ version: 1 });

    const results = await Promise.all([
      f.admin
        .post(`/api/v1/organizations/${f.organizationId}/invoices/${invoiceId}/payments`)
        .send({ amount: '50.00', method: 'cash' }),
      f.admin
        .post(`/api/v1/organizations/${f.organizationId}/invoices/${invoiceId}/payments`)
        .send({ amount: '50.00', method: 'bank_transfer' }),
    ]);

    expect(results.map((result) => result.status)).toEqual([201, 201]);

    const detail = await f.admin.get(
      `/api/v1/organizations/${f.organizationId}/invoices/${invoiceId}`,
    );
    expect(detail.body.invoice.payments).toHaveLength(2);
    expect(detail.body.invoice.status).toBe('paid');
    expect(detail.body.invoice.balance).toBe('0.00');
  });

  it('lets one of two concurrent issue attempts win and refuses the other', async () => {
    const f = await tenantWithCompletedJob('billing-issue-race');
    const created = await createInvoice(f);
    const invoiceId = created.body.invoice.id as string;
    const issue = () =>
      f.admin
        .post(`/api/v1/organizations/${f.organizationId}/invoices/${invoiceId}/issue`)
        .send({ version: 1 });

    const results = await Promise.all([issue(), issue()]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    expect(results.find((result) => result.status === 409)?.body.error.code).toMatch(
      /INVOICE_ALREADY_ISSUED|STALE_VERSION/,
    );
    expect(renderer.documents).toHaveLength(1);
  });

  it('refuses edits and void after issue, and records the void reason', async () => {
    const f = await tenantWithCompletedJob();
    const created = await createInvoice(f);
    const invoiceId = created.body.invoice.id as string;

    await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/invoices/${invoiceId}/issue`)
      .send({ version: 1 });

    const edited = await f.admin
      .patch(`/api/v1/organizations/${f.organizationId}/invoices/${invoiceId}`)
      .send({
        version: 2,
        lines: [{ description: 'Changed after issue', amount: '1.00' }],
      });
    expect(edited.status).toBe(409);
    expect(edited.body.error.code).toBe('INVOICE_ALREADY_ISSUED');

    const voided = await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/invoices/${invoiceId}/void`)
      .send({ version: 2, reason: 'duplicate charge' });
    expect(voided.status).toBe(200);
    expect(voided.body.invoice.status).toBe('void');
    expect(voided.body.invoice.voidReason).toBe('duplicate charge');
    expect(voided.body.invoice.voidedAt).toBeTruthy();
  });

  it('refuses to void a paid invoice', async () => {
    const f = await tenantWithCompletedJob();
    const created = await createInvoice(f, {
      lines: [{ description: 'Repair', amount: '100.00' }],
      taxRateBasisPoints: 0,
    });
    const invoiceId = created.body.invoice.id as string;

    await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/invoices/${invoiceId}/issue`)
      .send({ version: 1 });
    const paid = await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/invoices/${invoiceId}/payments`)
      .send({ amount: '100.00', method: 'cash' });
    expect(paid.status).toBe(201);

    const voided = await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/invoices/${invoiceId}/void`)
      .send({ version: 3, reason: 'customer disputed the charge' });
    expect(voided.status).toBe(409);
    expect(voided.body.error.code).toBe('ILLEGAL_TRANSITION');
  });

  it('keeps invoices away from a resident and gives a manager the billing grant', async () => {
    const f = await tenantWithCompletedJob();
    const created = await createInvoice(f);
    const invoiceId = created.body.invoice.id as string;

    const asResident = await f.resident.get(`/api/v1/organizations/${f.organizationId}/invoices`);
    expect(asResident.status).toBe(403);
    expect(
      (await f.resident.get(`/api/v1/organizations/${f.organizationId}/invoices/${invoiceId}`))
        .status,
    ).toBe(403);
    expect(
      (await f.resident.get(`/api/v1/organizations/${f.organizationId}/invoices/${invoiceId}/pdf`))
        .status,
    ).toBe(403);

    const manager = await addWithRole(
      f.admin,
      f.organizationId,
      'billing-manager@example.test',
      'manager',
    );
    const list = await manager.agent.get(`/api/v1/organizations/${f.organizationId}/invoices`);
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(1);
  });

  it('refuses a work order that is not completed and bills a job only once', async () => {
    const f = await tenantWithCompletedJob();
    const created = await createInvoice(f);
    expect(created.status).toBe(201);

    const second = await createInvoice(f);
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('CONFLICT');

    const openProperty = await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/properties`)
      .send({ name: 'Second Tower', code: 'ST-1' });
    const request = await f.resident
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
      .send({
        propertyId: openProperty.body.id,
        title: 'Another issue',
        description: 'A separate request that is still open.',
      });
    const order = await f.admin
      .post(
        `/api/v1/organizations/${f.organizationId}/maintenance-requests/${request.body.request.id}/work-orders`,
      )
      .send({ title: 'Open job' });

    const refused = await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/invoices`)
      .send({ workOrderId: order.body.workOrder.id, lines: [{ description: 'x', amount: '1' }] });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('CONFLICT');
  });

  it('prefills a draft when no lines are sent', async () => {
    const f = await tenantWithCompletedJob();
    const created = await createInvoice(f, {
      taxRateBasisPoints: 0,
      lines: undefined,
    });
    expect(created.status).toBe(201);
    expect(created.body.invoice.lines).toHaveLength(1);
    expect(created.body.invoice.lines[0].description).toContain('أمر العمل');
    expect(created.body.invoice.total).toBe('0.00');
  });
});
