import { maintenanceRequests } from '@fixflow/db';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, request } from '../../../test/helpers/app.js';
import { startTestDatabase, type TestDatabase } from '../../../test/helpers/database.js';
import { FakeRedis } from '../../../test/helpers/fake-redis.js';
import { createTenantFlow, type TestAgent } from '../../../test/helpers/tenant-flow.js';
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
import { NotificationService } from '../notifications/service.js';
import { OrganizationService } from '../organizations/service.js';
import { PropertyService } from '../properties/service.js';
import { WorkOrderService } from '../work-orders/service.js';

import { DashboardService } from './dashboard.js';
import { CsvExportService } from './export-csv.js';

/**
 * CSV export over the real HTTP stack and real PostgreSQL (P9-T3).
 *
 * The plan names four assertions, and each has a test here: a formula-shaped cell
 * exports escaped while the stored row stays untouched, an over-cap export answers
 * `413`, a generated file is only reachable through its signed expiring link, and
 * a link without a session is refused.
 *
 * The visibility rules are tested too, because an export is a **read of every
 * row** — the one place where forgetting `request.view_all` leaks a tenant's whole
 * queue instead of one mis-paginated page.
 */
const APP_ORIGIN = 'https://app.fixflow.test';

describe('csv export', () => {
  let tdb: TestDatabase;
  let emailQueue: InMemoryEmailQueue;
  let storage: InMemoryStorageDriver;
  let app: ReturnType<typeof createTestApp>;
  let flow: ReturnType<typeof createTenantFlow>;
  let services: {
    exports: CsvExportService;
  };

  beforeAll(async () => {
    tdb = await startTestDatabase();
  }, 180_000);

  afterAll(async () => {
    await tdb.close();
  });

  async function buildApp(
    overrides: { maxRows?: number; enqueue?: (payload: unknown) => Promise<string> } = {},
  ) {
    emailQueue = new InMemoryEmailQueue();
    const sessions = new SessionStore(new FakeRedis(), { ttlSeconds: 3_600 });
    const organizations = new OrganizationService({ db: tdb.db, sessions });
    const memberships = new MembershipService({
      db: tdb.db,
      sessions,
      emailQueue,
      webBaseUrl: APP_ORIGIN,
    });
    storage = new InMemoryStorageDriver();

    services = {
      exports: new CsvExportService({
        db: tdb.db,
        storage,
        // The signed-link flow is what a large export uses; the tests ask for it
        // explicitly with `?mode=job`, so no row count has to be faked.
        ...(overrides.maxRows === undefined ? {} : { maxRows: overrides.maxRows }),
        ...(overrides.enqueue === undefined ? {} : { enqueue: overrides.enqueue as never }),
      }),
    };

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
            limit: 100,
            windowMs: 60_000,
          }),
        }),
        workOrders: new WorkOrderService({ db: tdb.db }),
        notifications: new NotificationService({ db: tdb.db }),
        // The reports router mounts only when both are present: `/dashboard` and the
        // exports live in one module because they are one report surface.
        reports: new DashboardService({ db: tdb.db }),
        exports: services.exports,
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
  }

  beforeEach(async () => {
    await tdb.truncateAll();
    await buildApp();
  });

  async function tenant(suffix: string) {
    const admin = await flow.signIn(`admin-${suffix}@example.test`);
    const organizationId = await flow.createTenant(admin, `exp-${suffix}`);
    const property = await admin
      .post(`/api/v1/organizations/${organizationId}/properties`)
      .send({ name: 'Export Tower', code: `EX-${suffix.slice(0, 6)}` });
    const building = await admin
      .post(`/api/v1/organizations/${organizationId}/properties/${property.body.id}/buildings`)
      .send({ name: 'Block A' });
    const unit = await admin
      .post(`/api/v1/organizations/${organizationId}/buildings/${building.body.id}/units`)
      .send({ label: 'A-1' });
    const resident = await flow.addResident(
      admin,
      organizationId,
      `resident-${suffix}@example.test`,
    );

    return {
      admin,
      organizationId,
      resident,
      propertyId: property.body.id as string,
      unitId: unit.body.id as string,
    };
  }

  async function fileRequest(
    f: Awaited<ReturnType<typeof tenant>>,
    title: string,
  ): Promise<string> {
    const created = await f.resident.agent
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
      .send({ propertyId: f.propertyId, unitId: f.unitId, title, description: 'Broken.' });
    expect(created.status).toBe(201);
    return created.body.request.id as string;
  }

  /** Parses CSV, honouring quotes so a comma inside a cell stays inside it. */
  function parseCsv(body: string): string[][] {
    const text = body.startsWith('\uFEFF') ? body.slice(1) : body;
    const rows: string[][] = [];
    let row: string[] = [];
    let cell = '';
    let quoted = false;

    for (let i = 0; i < text.length; i += 1) {
      const char = text[i]!;

      if (quoted) {
        if (char === '"' && text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else if (char === '"') {
          quoted = false;
        } else {
          cell += char;
        }
        continue;
      }

      if (char === '"') {
        quoted = true;
      } else if (char === ',') {
        row.push(cell);
        cell = '';
      } else if (char === '\r' && text[i + 1] === '\n') {
        row.push(cell);
        rows.push(row);
        row = [];
        cell = '';
        i += 1;
      } else {
        cell += char;
      }
    }

    if (cell !== '' || row.length > 0) {
      row.push(cell);
      rows.push(row);
    }
    return rows;
  }

  /** Downloads the CSV as text, not as parsed JSON. */
  async function downloadCsv(
    agent: TestAgent,
    path: string,
    query: Record<string, string> = {},
  ): Promise<{ status: number; headers: Record<string, string>; body: string }> {
    const response = await agent
      .get(path)
      .query(query)
      .buffer(true)
      .parse((res, callback) => {
        let body = '';
        res.on('data', (chunk: Buffer) => {
          body += chunk.toString('utf8');
        });
        res.on('end', () => callback(null, body));
      });

    return {
      status: response.status,
      headers: response.headers as Record<string, string>,
      body: response.body as string,
    };
  }

  it('exports a stored formula-shaped title escaped, and leaves the row untouched', async () => {
    const f = await tenant('formula');
    const requestId = await fileRequest(f, '=HYPERLINK("http://evil.test","click")');

    // The stored title is exactly what the resident typed: escaping belongs to the
    // output format, not to the product's data (edge Q96).
    const [stored] = await tdb.db
      .select({ title: maintenanceRequests.title })
      .from(maintenanceRequests)
      .where(
        and(
          eq(maintenanceRequests.tenantId, f.organizationId),
          eq(maintenanceRequests.id, requestId),
        ),
      );
    expect(stored?.title).toBe('=HYPERLINK("http://evil.test","click")');

    const response = await downloadCsv(
      f.admin,
      `/api/v1/organizations/${f.organizationId}/exports/requests.csv`,
    );
    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('text/csv');

    const rows = parseCsv(response.body);
    const titleIndex = rows[0]!.indexOf('title');
    expect(titleIndex).toBeGreaterThan(-1);

    const dataRow = rows.find((row) => row[0] === 'REQ-000001');
    expect(dataRow).toBeDefined();
    // The leading apostrophe is the whole fix: the spreadsheet stores text.
    expect(dataRow![titleIndex]).toBe('\'=HYPERLINK("http://evil.test","click")');

    // And the file starts with a BOM, so Arabic survives Excel on Windows.
    expect(response.body.startsWith('\uFEFF')).toBe(true);
  });

  it('refuses an export above the row cap with 413 EXPORT_TOO_LARGE', async () => {
    // The cap is a constant of the feature; the check is what is tested, so the app
    // is rebuilt with a deliberately tiny one before any row exists.
    await buildApp({ maxRows: 0 });

    const admin = await flow.signIn('admin-cap@example.test');
    const organizationId = await flow.createTenant(admin, 'exp-cap');
    const property = await admin
      .post(`/api/v1/organizations/${organizationId}/properties`)
      .send({ name: 'Cap Tower', code: 'CAPT' });
    const building = await admin
      .post(`/api/v1/organizations/${organizationId}/properties/${property.body.id}/buildings`)
      .send({ name: 'B' });
    const unit = await admin
      .post(`/api/v1/organizations/${organizationId}/buildings/${building.body.id}/units`)
      .send({ label: 'U-1' });
    const resident = await flow.addResident(admin, organizationId, 'resident-cap@example.test');
    const filed = await resident.agent
      .post(`/api/v1/organizations/${organizationId}/maintenance-requests`)
      .send({
        propertyId: property.body.id,
        unitId: unit.body.id,
        title: 'Over the cap',
        description: 'Broken.',
      });
    expect(filed.status).toBe(201);

    const response = await admin.get(
      `/api/v1/organizations/${organizationId}/exports/requests.csv`,
    );
    expect(response.status).toBe(413);
    expect(response.body.error.code).toBe('EXPORT_TOO_LARGE');
  });

  it('keeps a resident to their own rows and gives staff the whole queue', async () => {
    const f = await tenant('scope');
    await fileRequest(f, 'Resident one');

    // A second member files a request the first resident must not export.
    const other = await flow.addResident(f.admin, f.organizationId, 'other-scope@example.test');
    const otherRequest = await other.agent
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
      .send({ propertyId: f.propertyId, title: 'Not yours', description: 'Also broken.' });
    expect(otherRequest.status).toBe(201);

    const resident = await downloadCsv(
      f.resident.agent,
      `/api/v1/organizations/${f.organizationId}/exports/requests.csv`,
    );
    expect(resident.status).toBe(200);
    expect(parseCsv(resident.body).slice(1)).toHaveLength(1);
    expect(resident.body).toContain('Resident one');
    expect(resident.body).not.toContain('Not yours');

    const staff = await downloadCsv(
      f.admin,
      `/api/v1/organizations/${f.organizationId}/exports/requests.csv`,
    );
    expect(staff.status).toBe(200);
    expect(parseCsv(staff.body).slice(1)).toHaveLength(2);
  });

  it('never exports another tenant rows', async () => {
    const a = await tenant('alpha');
    const b = await tenant('beta');
    await fileRequest(a, 'Alpha only');
    await fileRequest(b, 'Beta only');

    const fromA = await downloadCsv(
      a.admin,
      `/api/v1/organizations/${a.organizationId}/exports/requests.csv`,
    );
    expect(fromA.status).toBe(200);
    expect(fromA.body).toContain('Alpha only');
    expect(fromA.body).not.toContain('Beta only');

    // And a caller of one tenant cannot read another by editing the path.
    const crossTenant = await a.admin.get(
      `/api/v1/organizations/${b.organizationId}/exports/requests.csv`,
    );
    expect(crossTenant.status).toBe(404);
  });

  it('stores a job export and hands it out only through a signed expiring link', async () => {
    const f = await tenant('link');
    await fileRequest(f, 'Link me');

    const created = await f.admin.post(
      `/api/v1/organizations/${f.organizationId}/exports/requests/csv`,
    );
    expect(created.status).toBe(202);
    expect(created.body.export.kind).toBe('stored');

    /**
     * The disk driver signs `/api/v1/exports/raw/<key>?expires=…&signature=…`,
     * because the key's `exports/` prefix selects the route that serves CSV. The
     * in-memory driver mirrors that path, so this asserts the shape the real driver
     * produces rather than a `memory://` URL nobody would click.
     */
    const key = created.body.export.storageKey as string;
    expect(key.startsWith(`exports/${f.organizationId}/`)).toBe(true);
    expect(created.body.export.url).toContain('/exports/raw/');
    expect(await storage.exists(key)).toBe(true);

    // A link with a signature that driver never produced is refused.
    const forged = await request(app).get(
      `/api/v1/exports/raw/${encodeURIComponent(key)}?expires=${Math.floor(Date.now() / 1000) + 600}&signature=deadbeef`,
    );
    expect(forged.status).toBe(403);
  });

  it('queues a background export above the cap instead of building it in the request', async () => {
    const enqueued: Array<Record<string, unknown>> = [];
    await buildApp({
      maxRows: 0,
      enqueue: async (payload) => {
        enqueued.push(payload as Record<string, unknown>);
        return 'exports-job-1';
      },
    });

    const admin = await flow.signIn('admin-queued@example.test');
    const organizationId = await flow.createTenant(admin, 'exp-queued');
    const property = await admin
      .post(`/api/v1/organizations/${organizationId}/properties`)
      .send({ name: 'Queue Tower', code: 'QUEU' });
    const building = await admin
      .post(`/api/v1/organizations/${organizationId}/properties/${property.body.id}/buildings`)
      .send({ name: 'B' });
    const unit = await admin
      .post(`/api/v1/organizations/${organizationId}/buildings/${building.body.id}/units`)
      .send({ label: 'U-1' });
    const resident = await flow.addResident(admin, organizationId, 'resident-queued@example.test');
    const filed = await resident.agent
      .post(`/api/v1/organizations/${organizationId}/maintenance-requests`)
      .send({
        propertyId: property.body.id,
        unitId: unit.body.id,
        title: 'Needs a queued export',
        description: 'Broken.',
      });
    expect(filed.status).toBe(201);

    /**
     * The resident asks for their own rows. Above the cap that must become a job —
     * the file is written by the worker and mailed (edge Q95), not built in this
     * request and not refused with nothing the caller can do.
     */
    const response = await resident.agent.post(
      `/api/v1/organizations/${organizationId}/exports/requests/csv`,
    );
    expect(response.status).toBe(202);
    expect(response.body.export.kind).toBe('queued');
    expect(response.body.export.jobId).toBe('exports-job-1');

    expect(enqueued).toHaveLength(1);
    // The job carries the decision the API made, so the worker cannot export the
    // whole tenant to a resident who may only see their own queue.
    expect(enqueued[0]).toMatchObject({
      tenantId: organizationId,
      resource: 'requests',
    });
    expect(enqueued[0]!['scopeToMember']).not.toBeNull();
    expect(await storage.exists(`exports/${organizationId}/requests-0.csv`)).toBe(false);
  });

  it('answers 413 when a background export is not configured', async () => {
    // No `enqueue` and a zero cap: the honest answer is that the file was not built
    // and no job will build it, which is a 413 naming the limit — never a 202 for a
    // job that does not exist.
    await buildApp({ maxRows: 0 });

    const admin = await flow.signIn('admin-noproducer@example.test');
    const organizationId = await flow.createTenant(admin, 'exp-noproducer');
    const property = await admin
      .post(`/api/v1/organizations/${organizationId}/properties`)
      .send({ name: 'No Producer', code: 'NOPR' });
    const building = await admin
      .post(`/api/v1/organizations/${organizationId}/properties/${property.body.id}/buildings`)
      .send({ name: 'B' });
    const unit = await admin
      .post(`/api/v1/organizations/${organizationId}/buildings/${building.body.id}/units`)
      .send({ label: 'U-1' });
    const resident = await flow.addResident(admin, organizationId, 'resident-np@example.test');
    await resident.agent
      .post(`/api/v1/organizations/${organizationId}/maintenance-requests`)
      .send({ propertyId: property.body.id, unitId: unit.body.id, title: 'x', description: 'y' });

    const response = await admin.post(
      `/api/v1/organizations/${organizationId}/exports/requests/csv`,
    );
    expect(response.status).toBe(413);
    expect(response.body.error.code).toBe('EXPORT_TOO_LARGE');
  });

  it('counts work orders for the cap, so a work-order export is not silently unbounded', async () => {
    await buildApp({ maxRows: 0 });

    const admin = await flow.signIn('admin-wo-cap@example.test');
    const organizationId = await flow.createTenant(admin, 'exp-wo');
    const property = await admin
      .post(`/api/v1/organizations/${organizationId}/properties`)
      .send({ name: 'WO Tower', code: 'WOTW' });
    const building = await admin
      .post(`/api/v1/organizations/${organizationId}/properties/${property.body.id}/buildings`)
      .send({ name: 'B' });
    const unit = await admin
      .post(`/api/v1/organizations/${organizationId}/buildings/${building.body.id}/units`)
      .send({ label: 'U-1' });
    const resident = await flow.addResident(admin, organizationId, 'resident-wo@example.test');
    const filed = await resident.agent
      .post(`/api/v1/organizations/${organizationId}/maintenance-requests`)
      .send({ propertyId: property.body.id, unitId: unit.body.id, title: 'WO', description: 'y' });
    const requestId = filed.body.request.id as string;
    await admin
      .post(`/api/v1/organizations/${organizationId}/maintenance-requests/${requestId}/work-orders`)
      .send({ title: 'Fix it' });

    // The work-order count used to be a hard-coded 0, which made the cap invisible
    // on that resource. One row against a zero cap must still be refused.
    const response = await admin.get(
      `/api/v1/organizations/${organizationId}/exports/work-orders.csv`,
    );
    expect(response.status).toBe(413);
    expect(response.body.error.code).toBe('EXPORT_TOO_LARGE');
  });

  it('answers 401 without a session', async () => {
    const f = await tenant('anon');
    const response = await request(app).get(
      `/api/v1/organizations/${f.organizationId}/exports/requests.csv`,
    );
    expect(response.status).toBe(401);
  });

  it('exports work orders with their request code and assignees', async () => {
    const f = await tenant('orders');
    const requestId = await fileRequest(f, 'Order parent');

    const created = await f.admin
      .post(
        `/api/v1/organizations/${f.organizationId}/maintenance-requests/${requestId}/work-orders`,
      )
      .send({ title: 'Replace the valve' });
    expect(created.status).toBe(201);

    const response = await downloadCsv(
      f.admin,
      `/api/v1/organizations/${f.organizationId}/exports/work-orders.csv`,
    );
    expect(response.status).toBe(200);

    const rows = parseCsv(response.body);
    expect(rows[0]).toContain('request_code');
    expect(rows[0]).toContain('title');
    const dataRow = rows[1]!;
    expect(dataRow[rows[0]!.indexOf('request_code')]).toBe('REQ-000001');
    expect(dataRow[rows[0]!.indexOf('title')]).toBe('Replace the valve');
  });
});
