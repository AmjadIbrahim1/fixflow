import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, request } from '../../../test/helpers/app.js';
import { startTestDatabase, type TestDatabase } from '../../../test/helpers/database.js';
import { FakeRedis } from '../../../test/helpers/fake-redis.js';
import { extractPdfText, hasShapedArabic } from '../../../test/helpers/pdf-text.js';
import { createTenantFlow } from '../../../test/helpers/tenant-flow.js';
import { InMemoryEmailQueue } from '../../lib/email-queue.js';
import { PdfBrowser, resolveBrowserExecutable, type PdfRenderer } from '../../lib/pdf-browser.js';
import { RateLimiter } from '../../lib/rate-limiter.js';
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
import { PdfExportService } from './export-pdf.js';

/**
 * PDF reports over the real HTTP stack, the real database and a real browser
 * (P9-T4).
 *
 * The plan names three assertions — a PDF of more than zero pages whose extracted
 * text carries the request code, an Arabic layout that is actually right-to-left,
 * and concurrent requests that queue instead of exhausting memory — plus the rule
 * the whole export family lives or dies by: a resident prints their own rows and
 * nothing else.
 *
 * ## Why this is the only suite that skips
 *
 * The layout is tested as a string (`pdf-layout.test.ts`) and the queue as
 * arithmetic (`pdf-browser.test.ts`), both with no browser. This file needs
 * Chromium, and a CI runner without one must report "skipped" rather than fail —
 * that is the plan's "skip-if-no-browser in CI, run in the browser-enabled job".
 * A machine that *has* a browser but cannot launch it does not skip: that is a
 * failure, and hiding it would be the worst of both.
 */
const browserAvailable = resolveBrowserExecutable() !== null;
const maybeIt = browserAvailable ? it : it.skip;

/** The browser is shared by the whole file: relaunching per test would be the bug. */
const browser = new PdfBrowser({ maxConcurrent: 2 });

describe('pdf export', () => {
  let tdb: TestDatabase;
  let emailQueue: InMemoryEmailQueue;
  let app: ReturnType<typeof createTestApp>;
  let flow: ReturnType<typeof createTenantFlow>;
  let pdf: PdfExportService;

  beforeAll(async () => {
    tdb = await startTestDatabase();
  }, 180_000);

  afterAll(async () => {
    await browser.close();
    await tdb.close();
  });

  function buildApp(options: { maxRows?: number; renderer?: PdfRenderer } = {}): void {
    emailQueue = new InMemoryEmailQueue();
    const sessions = new SessionStore(new FakeRedis(), { ttlSeconds: 3_600 });
    const organizations = new OrganizationService({ db: tdb.db, sessions });
    const memberships = new MembershipService({
      db: tdb.db,
      sessions,
      emailQueue,
      webBaseUrl: 'https://app.fixflow.test',
    });

    pdf = new PdfExportService({
      db: tdb.db,
      renderer: options.renderer ?? browser,
      ...(options.maxRows === undefined ? {} : { maxRows: options.maxRows }),
    });

    app = createTestApp({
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
        reports: new DashboardService({ db: tdb.db }),
        pdf,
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
    buildApp();
  });

  /** A tenant with a property, a building, a unit and a resident — Arabic-labelled. */
  async function tenant(suffix: string) {
    const admin = await flow.signIn(`admin-${suffix}@example.test`);
    const organizationId = await flow.createTenant(admin, `pdf-${suffix}`);
    const property = await admin
      .post(`/api/v1/organizations/${organizationId}/properties`)
      .send({ name: 'برج النخيل', code: `PF-${suffix.slice(0, 6)}` });
    const building = await admin
      .post(`/api/v1/organizations/${organizationId}/properties/${property.body.id}/buildings`)
      .send({ name: 'مبنى أ' });
    const unit = await admin
      .post(`/api/v1/organizations/${organizationId}/buildings/${building.body.id}/units`)
      .send({ label: 'شقة ١٢' });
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
    description = 'المياه تنزل من تحت الحوض.',
  ): Promise<string> {
    const created = await f.resident.agent
      .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
      .send({ propertyId: f.propertyId, unitId: f.unitId, title, description });
    expect(created.status).toBe(201);
    return created.body.request.id as string;
  }

  /** Downloads a PDF as bytes; supertest would otherwise try to parse it as JSON. */
  async function downloadPdf(
    agent: ReturnType<typeof request.agent>,
    path: string,
    query: Record<string, string> = {},
  ): Promise<{ status: number; headers: Record<string, string>; body: Buffer }> {
    const response = await agent
      .get(path)
      .query(query)
      .buffer(true)
      .parse((res, callback) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => callback(null, Buffer.concat(chunks)));
      });

    return {
      status: response.status,
      headers: response.headers as Record<string, string>,
      body: response.body as Buffer,
    };
  }

  maybeIt(
    'renders a PDF whose text carries the request code',
    async () => {
      const f = await tenant('basic');
      await fileRequest(f, 'تسريب مياه في الحمام');

      const response = await downloadPdf(
        f.admin,
        `/api/v1/organizations/${f.organizationId}/exports/requests.pdf`,
      );

      expect(response.status).toBe(200);
      expect(response.headers['content-type']).toContain('application/pdf');
      expect(response.headers['content-disposition']).toContain('requests-');
      expect(response.body.subarray(0, 5).toString('latin1')).toBe('%PDF-');

      const { pages, text, size } = await extractPdfText(new Uint8Array(response.body));
      expect(pages).toBeGreaterThan(0);
      // Landscape, measured on the produced page rather than read off the options:
      // ten columns are printed across the sheet, which is what the layout declares.
      expect(size.width).toBeGreaterThan(size.height);
      // The whole point of the document: the code a person reads off the sheet.
      //
      // `REQ-000001` and `REQ- 000001` are the same document: pdf.js splits a text run
      // where the hyphen glyph sits on its own advance, which is an extraction
      // artifact rather than a broken code.
      expect(text).toMatch(/REQ-\s?000001/);
    },
    60_000,
  );

  maybeIt(
    'shapes Arabic instead of dropping it',
    async () => {
      const f = await tenant('shaping');
      await fileRequest(f, 'تسريب مياه في الحمام');

      const response = await downloadPdf(
        f.admin,
        `/api/v1/organizations/${f.organizationId}/exports/requests.pdf`,
      );
      const { text } = await extractPdfText(new Uint8Array(response.body));

      // Shaped glyphs come back in the presentation-forms block. Their presence is
      // the proof that Chromium found an Arabic font, joined the letters and embedded
      // the result — a report with no Arabic font extracts boxes or nothing.
      expect(hasShapedArabic(text)).toBe(true);
    },
    60_000,
  );

  maybeIt(
    'honours ?lang=en with an English report',
    async () => {
      const f = await tenant('english');
      await fileRequest(f, 'Water leak in the bathroom');

      const response = await downloadPdf(
        f.admin,
        `/api/v1/organizations/${f.organizationId}/exports/requests.pdf`,
        { lang: 'en' },
      );
      expect(response.status).toBe(200);

      const { text } = await extractPdfText(new Uint8Array(response.body));
      expect(text).toContain('Maintenance requests report');
      expect(text).toContain('Pending review');
      // Arabic-only wording must not appear in the English document.
      expect(text).not.toContain('تقرير');
    },
    60_000,
  );

  maybeIt(
    'keeps a resident’s report to their own rows',
    async () => {
      const f = await tenant('scope');
      await fileRequest(f, 'Resident one');

      const other = await flow.addResident(f.admin, f.organizationId, 'other-pdf@example.test');
      const otherRequest = await other.agent
        .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
        .send({ propertyId: f.propertyId, title: 'Not yours', description: 'Also broken.' });
      expect(otherRequest.status).toBe(201);

      const mine = await downloadPdf(
        f.resident.agent,
        `/api/v1/organizations/${f.organizationId}/exports/requests.pdf`,
      );
      expect(mine.status).toBe(200);

      const { text } = await extractPdfText(new Uint8Array(mine.body));
      expect(text).toContain('Resident one');
      expect(text).not.toContain('Not yours');

      // A dispatcher's report covers the whole queue: same route, same code, a
      // different answer to "which rows may I see".
      const staff = await downloadPdf(
        f.admin,
        `/api/v1/organizations/${f.organizationId}/exports/requests.pdf`,
      );
      const all = await extractPdfText(new Uint8Array(staff.body));
      expect(all.text).toContain('Resident one');
      expect(all.text).toContain('Not yours');
    },
    90_000,
  );

  it('refuses a report above the row cap with 413 instead of printing a partial queue', async () => {
    buildApp({ maxRows: 0 });

    const admin = await flow.signIn('admin-pdf-cap@example.test');
    const organizationId = await flow.createTenant(admin, 'pdf-cap');
    const property = await admin
      .post(`/api/v1/organizations/${organizationId}/properties`)
      .send({ name: 'Cap Tower', code: 'CAP-1' });
    const created = await admin
      .post(`/api/v1/organizations/${organizationId}/maintenance-requests`)
      .send({ propertyId: property.body.id, title: 'One row', description: 'Broken.' });
    expect(created.status).toBe(201);

    const response = await admin.get(
      `/api/v1/organizations/${organizationId}/exports/requests.pdf`,
    );

    expect(response.status).toBe(413);
    expect(response.body.error.code).toBe('EXPORT_TOO_LARGE');
  }, 60_000);

  maybeIt(
    'queues concurrent renders rather than opening a page each',
    async () => {
      const f = await tenant('concurrent');
      await fileRequest(f, 'Concurrent one');

      /**
       * Four at once against a browser whose cap is two. The queue itself is proved
       * without a browser (`pdf-browser.test.ts`); what this adds is the part a unit
       * test cannot see — that the real renderer survives the overlap and every
       * caller gets a complete document.
       */
      const responses = await Promise.all(
        [0, 1, 2, 3].map(() =>
          downloadPdf(f.admin, `/api/v1/organizations/${f.organizationId}/exports/requests.pdf`),
        ),
      );

      for (const response of responses) {
        expect(response.status).toBe(200);
        expect(response.body.subarray(0, 5).toString('latin1')).toBe('%PDF-');
      }

      const extracted = await extractPdfText(new Uint8Array(responses[0]!.body));
      expect(extracted.text).toMatch(/REQ-\s?000001/);
    },
    120_000,
  );

  it('answers 401 without a session', async () => {
    const response = await request(app).get(
      '/api/v1/organizations/00000000-0000-7000-8000-000000000000/exports/requests.pdf',
    );

    expect(response.status).toBe(401);
  });
});
