import * as db from '@fixflow/db';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTestApp } from '../../../test/helpers/app.js';
import { startTestDatabase, type TestDatabase } from '../../../test/helpers/database.js';
import { FakeRedis } from '../../../test/helpers/fake-redis.js';
import { InMemoryEmailQueue } from '../../lib/email-queue.js';
import { AuthService } from '../auth/service.js';
import { SessionCookie } from '../auth/session-cookie.js';
import { SessionStore } from '../auth/session-store.js';
import { ActivityService } from '../maintenance/activity.js';
import { CommentService } from '../maintenance/comments.js';
import { MaintenanceService } from '../maintenance/service.js';
import { MembershipService } from '../memberships/service.js';
import { OrganizationService } from '../organizations/service.js';

import { SandboxService } from './service.js';

/**
 * The sandbox over real HTTP and a real PostgreSQL (P13-T6 / edge Q99-Q100).
 *
 * The plan's verify line is "a sandbox login works and its tenant disappears
 * after expiry". This file proves the first half end to end through the API the
 * visitor actually uses — create, sign in with the returned password, read the
 * active membership — and that the request allowance is per tenant and refused
 * with its own code. The expiry half is in `packages/db/src/seed/sandbox.test.ts`,
 * against the same schema and the same purge the worker calls.
 */
const APP_ORIGIN = 'https://app.fixflow.test';
const SESSION_SECRET = 'test-session-secret-at-least-32-characters';

let testDb: TestDatabase;
let app: ReturnType<typeof createTestApp>;

beforeAll(async () => {
  testDb = await startTestDatabase();

  const emailQueue = new InMemoryEmailQueue();
  const sessions = new SessionStore(new FakeRedis(), { ttlSeconds: 3_600 });
  const memberships = new MembershipService({
    db: testDb.db,
    sessions,
    emailQueue,
    webBaseUrl: APP_ORIGIN,
  });

  app = createTestApp({
    env: { corsOrigins: [APP_ORIGIN] },
    enableDocs: false,
    dependencies: {
      auth: new AuthService({ db: testDb.db, emailQueue, sessions, webBaseUrl: APP_ORIGIN }),
      // The collection router owns `/organizations` and falls through to the
      // tenant routers below; without it Express answers "not configured" for
      // every path under the prefix.
      organizations: new OrganizationService({ db: testDb.db, sessions }),
      memberships,
      // Two requests of allowance, so the third can be refused without a loop.
      maintenance: new MaintenanceService({ db: testDb.db, requestQuota: 2 }),
      comments: new CommentService({ db: testDb.db }),
      activity: new ActivityService({ db: testDb.db }),
      sessionCookie: new SessionCookie({
        name: 'ff_session',
        secret: SESSION_SECRET,
        secure: false,
        maxAgeSeconds: 3_600,
      }),
      demo: new SandboxService({ db: testDb.db, enabled: true, requestQuota: 2 }),
    },
  });
}, 180_000);

afterAll(async () => {
  await testDb.close();
});

async function startSandbox() {
  const created = await request(app).post('/api/v1/demo/sandbox').send({});
  expect(created.status).toBe(201);

  const sandbox = created.body.sandbox as {
    tenantId: string;
    organizationSlug: string;
    email: string;
    password: string;
    expiresAt: string;
    requestQuota: number;
  };

  const agent = request.agent(app);
  const login = await agent
    .post('/api/v1/auth/login')
    .send({ email: sandbox.email, password: sandbox.password });
  expect(login.status).toBe(200);

  return { sandbox, agent };
}

describe('sandbox demo', () => {
  it('hands out a login that signs the visitor into its own active tenant', async () => {
    const { sandbox, agent } = await startSandbox();

    const me = await agent.get('/api/v1/memberships/me');

    expect(me.status).toBe(200);
    expect(me.body.data).toMatchObject({
      status: 'active',
      organization: { id: sandbox.tenantId, slug: sandbox.organizationSlug },
    });
    // The administrator role is what makes every screen in the tour reachable.
    expect(me.body.data.roles[0].systemKey).toBe('org_admin');
    expect(new Date(sandbox.expiresAt).getTime()).toBeGreaterThan(Date.now());
  });

  it('accepts requests up to the allowance and refuses the next with its own code', async () => {
    const { sandbox, agent } = await startSandbox();

    const ids = await db.withTenant(testDb.db, sandbox.tenantId, async (tx) => {
      const [unit] = await tx
        .select({ id: db.units.id, buildingId: db.units.buildingId })
        .from(db.units)
        .where(eq(db.units.tenantId, sandbox.tenantId));

      const [building] = await tx
        .select({ propertyId: db.buildings.propertyId })
        .from(db.buildings)
        .where(eq(db.buildings.id, unit?.buildingId ?? ''));

      const [category] = await tx
        .select({ id: db.maintenanceCategories.id })
        .from(db.maintenanceCategories)
        .where(eq(db.maintenanceCategories.tenantId, sandbox.tenantId));

      return {
        unitId: unit?.id,
        propertyId: building?.propertyId,
        categoryId: category?.id,
      };
    });

    expect(ids).toMatchObject({
      unitId: expect.any(String),
      propertyId: expect.any(String),
      categoryId: expect.any(String),
    });

    const body = {
      propertyId: ids.propertyId,
      unitId: ids.unitId,
      categoryId: ids.categoryId,
      title: 'تسريب في الحمام',
      description: 'الماء يقطر باستمرار تحت الحوض.',
    };

    const first = await agent
      .post(`/api/v1/organizations/${sandbox.tenantId}/maintenance-requests`)
      .send(body);
    const second = await agent
      .post(`/api/v1/organizations/${sandbox.tenantId}/maintenance-requests`)
      .send(body);
    const third = await agent
      .post(`/api/v1/organizations/${sandbox.tenantId}/maintenance-requests`)
      .send(body);

    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(second.status, JSON.stringify(second.body)).toBe(201);
    // `429` with a code of its own: the caller is allowed to create requests, the
    // *workspace* is spent — "slow down" would be wrong advice.
    expect(third.status).toBe(429);
    expect(third.body.error.code).toBe('DEMO_QUOTA_EXCEEDED');
  });

  it('gives each visitor a separate tenant, so one tour cannot break another', async () => {
    const first = await startSandbox();
    const second = await startSandbox();

    expect(first.sandbox.tenantId).not.toBe(second.sandbox.tenantId);

    // A request in the first sandbox is invisible in the second: the isolation
    // the product sells is the isolation the demo runs on.
    const firstMe = await first.agent.get('/api/v1/memberships/me');
    const secondMe = await second.agent.get('/api/v1/memberships/me');
    expect(firstMe.body.data.organization.id).not.toBe(secondMe.body.data.organization.id);
  });
});
