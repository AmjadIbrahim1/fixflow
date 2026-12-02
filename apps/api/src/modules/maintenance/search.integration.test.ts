import { maintenanceRequests } from '@fixflow/db';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp } from '../../../test/helpers/app.js';
import { startTestDatabase, type TestDatabase } from '../../../test/helpers/database.js';
import { FakeRedis } from '../../../test/helpers/fake-redis.js';
import { createTenantFlow, type TestAgent } from '../../../test/helpers/tenant-flow.js';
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
import { requestSearchCondition } from './search.js';
import { MaintenanceService } from './service.js';

/**
 * Arabic-aware search (P9-T5).
 *
 * The queue's search box must find what the person meant, not what they typed:
 * the same name spelled with or without hamza, alef maqsura versus ya, Arabic-Indic
 * versus Latin digits, and with or without the diacritics a phone keyboard adds.
 * Everything here goes through the real HTTP endpoint and a real PostgreSQL, so a
 * passing suite means the generated column, the SQL normalizer and the query
 * agree — not that a TypeScript helper agreed with itself.
 */
const APP_ORIGIN = 'https://app.fixflow.test';

describe('maintenance search', () => {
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

  /** A tenant whose only unit is labelled in Arabic, and a resident in it. */
  async function tenantWithArabicUnit() {
    const admin = await flow.signIn('search-admin@example.test');
    const organizationId = await flow.createTenant(admin, 'search-tenant');

    const property = await admin
      .post(`/api/v1/organizations/${organizationId}/properties`)
      .send({ name: 'Search Tower', code: 'ST-1' });
    const building = await admin
      .post(`/api/v1/organizations/${organizationId}/properties/${property.body.id}/buildings`)
      .send({ name: 'Block S' });
    const unit = await admin
      .post(`/api/v1/organizations/${organizationId}/buildings/${building.body.id}/units`)
      .send({ label: 'شقة ١٢' });

    const { agent: resident, membershipId: residentMembershipId } = await flow.addResident(
      admin,
      organizationId,
      'search-resident@example.test',
    );

    return {
      admin,
      resident,
      residentMembershipId,
      organizationId,
      propertyId: property.body.id as string,
      unitId: unit.body.id as string,
    };
  }

  interface Fixture {
    admin: TestAgent;
    resident: TestAgent;
    residentMembershipId: string;
    organizationId: string;
    propertyId: string;
    unitId: string;
  }

  function file(f: Fixture, overrides: Record<string, unknown> = {}) {
    return f.resident.post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`).send({
      propertyId: f.propertyId,
      unitId: f.unitId,
      title: 'مشكلة في التكييف',
      description: 'المكيف لا يبرد منذ أمس.',
      ...overrides,
    });
  }

  function search(f: Fixture, query: string) {
    return f.resident.get(
      `/api/v1/organizations/${f.organizationId}/maintenance-requests?q=${encodeURIComponent(query)}`,
    );
  }

  it('finds أ with a bare alef query', async () => {
    const f = await tenantWithArabicUnit();
    await file(f, {
      title: 'تسريب مياه عند أحمد',
      description: 'المياه تتساقط من السقف.',
    });

    const found = await search(f, 'احمد');

    expect(found.status).toBe(200);
    expect(found.body.data.map((row: { title: string }) => row.title)).toEqual([
      'تسريب مياه عند أحمد',
    ]);
  });

  it('finds alef maqsura written with a final ya in the query', async () => {
    const f = await tenantWithArabicUnit();
    await file(f, {
      title: 'نافذة مكسورة عند مصطفى',
      description: 'الزجاج مكسور ولا يغلق.',
    });

    const found = await search(f, 'مصطفي');

    expect(found.body.data).toHaveLength(1);
    expect(found.body.data[0].title).toContain('مصطفى');
  });

  it('finds Latin digits with Arabic-Indic digits in the query', async () => {
    const f = await tenantWithArabicUnit();
    await file(f, {
      title: 'قراءة عداد غير صحيحة',
      description: 'القراءة المسجلة 2024 لا تطابق العداد.',
    });

    const found = await search(f, '٢٠٢٤');

    expect(found.body.data).toHaveLength(1);
  });

  it('ignores the diacritics in the stored text', async () => {
    const f = await tenantWithArabicUnit();
    await file(f, {
      title: 'انقطاع كَهْرَبَاء في المطبخ',
      description: 'المقبس لا يعمل.',
    });

    const found = await search(f, 'كهرباء');

    expect(found.body.data).toHaveLength(1);
  });

  it('searches the unit label as well as the request text', async () => {
    const f = await tenantWithArabicUnit();

    await file(f);

    const found = await search(f, '١٢');

    expect(found.body.data).toHaveLength(1);
    expect(found.body.data[0].title).toBe('مشكلة في التكييف');
  });

  it('plans a selective Arabic search through the trigram index', async () => {
    const f = await tenantWithArabicUnit();
    const matching = await file(f, {
      title: 'تسريب مياه عند أحمد',
      description: 'المياه تتساقط من السقف.',
    });
    expect(matching.status).toBe(201);

    // Enough rows for the planner's choice to mean something: a handful of
    // requests never justifies an index, so a plan taken against a five-row table
    // would prove nothing. The rows are inserted through the owner connection
    // with the tenant context set, exactly as a data migration must, so RLS stays
    // in force while the table is seeded.
    const seeding = await tdb.pool.connect();
    try {
      await seeding.query('begin');
      await seeding.query("select set_config('app.current_tenant', $1, true)", [f.organizationId]);
      await seeding.query(
        `insert into maintenance_requests
           (tenant_id, code, property_id, unit_id, requester_member_id, title, description)
         select $1, 'BULK-' || g, $2, $3, $4,
                'مشكلة رقم ' || g || ' في التكييف والمياه',
                'وصف طويل رقم ' || g || ' للمبنى الثاني'
         from generate_series(1, 20000) g`,
        [f.organizationId, f.propertyId, f.unitId, f.residentMembershipId],
      );
      await seeding.query('commit');
    } catch (error) {
      await seeding.query('rollback');
      throw error;
    } finally {
      seeding.release();
    }
    await tdb.pool.query('analyze maintenance_requests');

    const condition = requestSearchCondition('احمد', []);
    const statement = tdb.db
      .select({ id: maintenanceRequests.id })
      .from(maintenanceRequests)
      .where(and(eq(maintenanceRequests.tenantId, f.organizationId), condition));
    const { sql: text, params } = statement.toSQL();

    const explaining = await tdb.pool.connect();
    let plan: string;
    try {
      await explaining.query('begin');
      await explaining.query("select set_config('app.current_tenant', $1, true)", [
        f.organizationId,
      ]);
      const result = await explaining.query<{ 'QUERY PLAN': string }>(
        `explain (analyze, buffers) ${text}`,
        params,
      );
      plan = result.rows.map((row) => row['QUERY PLAN']).join('\n');
      await explaining.query('rollback');
    } catch (error) {
      await explaining.query('rollback');
      throw error;
    } finally {
      explaining.release();
    }

    expect(plan).toContain('maintenance_requests_search_trgm_idx');
    expect(plan).toContain('Bitmap Index Scan');
  }, 120_000);

  it('treats an empty query as no filter at all', async () => {
    const f = await tenantWithArabicUnit();
    await file(f);

    const empty = await search(f, '');
    expect(empty.status).toBe(200);
    expect(empty.body.data).toHaveLength(1);

    const unfiltered = await f.resident.get(
      `/api/v1/organizations/${f.organizationId}/maintenance-requests`,
    );
    expect(unfiltered.body.data).toHaveLength(1);
  });
});
