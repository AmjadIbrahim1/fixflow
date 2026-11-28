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

import { CategoryService } from './service.js';

/**
 * Maintenance categories, over HTTP (P5-T1).
 *
 * What is actually being decided here:
 *
 *  - **Depth stops at three.** A category tree that can nest forever becomes a
 *    menu nobody can navigate, and a request form with a hundred levels is a form
 *    people abandon. Three levels (root → child → grandchild) is the product
 *    ruling; a fourth is refused with `DEPTH_EXCEEDED`.
 *  - **Disabling hides a subtree from *selection*, never from history.** Turning
 *    off "Plumbing" must not make last month's plumbing request lose its category;
 *    it must only stop the subtree being offered for new requests (edgeCases E44).
 *  - **A move cannot create a cycle.** Re-parenting a category under its own
 *    descendant would detach that subtree from every root and make it unreachable
 *    in the picker while still being live in the database.
 */
const APP_ORIGIN = 'https://app.fixflow.test';

describe('maintenance categories', () => {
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
        categories: new CategoryService({ db: tdb.db }),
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

  async function adminTenant() {
    const admin = await flow.signIn('categories-admin@example.test');
    const organizationId = await flow.createTenant(admin, 'cat-tenant');
    return { admin, organizationId };
  }

  async function createCategory(
    admin: Awaited<ReturnType<typeof flow.signIn>>,
    organizationId: string,
    body: Record<string, unknown>,
  ) {
    return admin.post(`/api/v1/organizations/${organizationId}/categories`).send(body);
  }

  it('creates a three-level tree and returns it nested', async () => {
    const { admin, organizationId } = await adminTenant();

    const plumbing = await createCategory(admin, organizationId, {
      nameAr: 'سباكة',
      nameEn: 'Plumbing',
      defaultPriority: 'high',
    });
    expect(plumbing.status).toBe(201);
    expect(plumbing.body.defaultPriority).toBe('high');

    const leak = await createCategory(admin, organizationId, {
      nameAr: 'تسريب',
      nameEn: 'Leak',
      parentId: plumbing.body.id,
    });
    expect(leak.status).toBe(201);

    const drip = await createCategory(admin, organizationId, {
      nameAr: 'تنقيط',
      nameEn: 'Drip',
      parentId: leak.body.id,
    });
    expect(drip.status).toBe(201);

    const tree = await admin.get(`/api/v1/organizations/${organizationId}/categories`);
    expect(tree.status).toBe(200);
    expect(tree.body.data).toHaveLength(1);
    expect(tree.body.data[0].children).toHaveLength(1);
    expect(tree.body.data[0].children[0].children).toHaveLength(1);
    expect(tree.body.data[0].children[0].children[0].nameEn).toBe('Drip');
  });

  it('refuses a fourth level with DEPTH_EXCEEDED', async () => {
    const { admin, organizationId } = await adminTenant();

    const first = await createCategory(admin, organizationId, { nameAr: 'أ', nameEn: 'One' });
    const second = await createCategory(admin, organizationId, {
      nameAr: 'ب',
      nameEn: 'Two',
      parentId: first.body.id,
    });
    const third = await createCategory(admin, organizationId, {
      nameAr: 'ج',
      nameEn: 'Three',
      parentId: second.body.id,
    });
    expect(third.status).toBe(201);

    const fourth = await createCategory(admin, organizationId, {
      nameAr: 'د',
      nameEn: 'Four',
      parentId: third.body.id,
    });
    expect(fourth.status).toBe(400);
    expect(fourth.body.error.code).toBe('DEPTH_EXCEEDED');
  });

  it('hides a disabled subtree from the picker but keeps it in the full tree', async () => {
    const { admin, organizationId } = await adminTenant();

    const plumbing = await createCategory(admin, organizationId, {
      nameAr: 'سباكة',
      nameEn: 'Plumbing',
    });
    const leak = await createCategory(admin, organizationId, {
      nameAr: 'تسريب',
      nameEn: 'Leak',
      parentId: plumbing.body.id,
    });
    await createCategory(admin, organizationId, {
      nameAr: 'كهرباء',
      nameEn: 'Electrical',
    });

    const disabled = await admin
      .patch(`/api/v1/organizations/${organizationId}/categories/${plumbing.body.id}`)
      .send({ isDisabled: true });
    expect(disabled.status).toBe(200);
    expect(disabled.body.isDisabled).toBe(true);
    // The child was not individually disabled: it is hidden *because* its ancestor
    // is, which is what "cascade for selection only" means.
    expect(disabled.body.id).toBe(plumbing.body.id);

    const picker = await admin.get(
      `/api/v1/organizations/${organizationId}/categories?available=true`,
    );
    const pickerNames = (picker.body.data as Array<{ nameEn: string }>).map((node) => node.nameEn);
    expect(pickerNames).toEqual(['Electrical']);

    const full = await admin.get(
      `/api/v1/organizations/${organizationId}/categories?includeDisabled=true`,
    );
    // Both roots, ordered by `sort` (equal here) and then by name — a deterministic
    // tie-break, because two categories created with the same sort must not swap
    // places between two requests.
    expect((full.body.data as Array<{ nameEn: string }>).map((node) => node.nameEn)).toEqual([
      'Electrical',
      'Plumbing',
    ]);
    const plumbingNode = (full.body.data as Array<{ nameEn: string; children: unknown[] }>).find(
      (node) => node.nameEn === 'Plumbing',
    );
    expect(plumbingNode?.children).toHaveLength(1);

    // The child is still live: it is hidden by its parent, not disabled itself.
    expect(leak.body.isDisabled).toBe(false);
  });

  it('refuses to move a category under its own descendant', async () => {
    const { admin, organizationId } = await adminTenant();

    const parent = await createCategory(admin, organizationId, { nameAr: 'أ', nameEn: 'Parent' });
    const child = await createCategory(admin, organizationId, {
      nameAr: 'ب',
      nameEn: 'Child',
      parentId: parent.body.id,
    });

    const moved = await admin
      .patch(`/api/v1/organizations/${organizationId}/categories/${parent.body.id}`)
      .send({ parentId: child.body.id });

    expect(moved.status).toBe(400);
    expect(moved.body.error.code).toBe('VALIDATION_ERROR');
    expect(moved.body.error.details[0].path).toBe('parentId');
  });

  it('refuses category management to a resident', async () => {
    const { admin, organizationId } = await adminTenant();
    const { agent: resident } = await flow.addResident(
      admin,
      organizationId,
      'categories-resident@example.test',
    );

    const refused = await resident
      .post(`/api/v1/organizations/${organizationId}/categories`)
      .send({ nameAr: 'أ', nameEn: 'Sneaky' });

    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('FORBIDDEN');
  });

  it("answers 404 for another tenant's category", async () => {
    const { admin, organizationId } = await adminTenant();
    const category = await createCategory(admin, organizationId, { nameAr: 'أ', nameEn: 'Mine' });

    const other = await flow.signIn('categories-other@example.test');
    const otherOrg = await flow.createTenant(other, 'cat-other');

    const peek = await other
      .patch(`/api/v1/organizations/${otherOrg}/categories/${category.body.id}`)
      .send({ nameEn: 'Hijacked' });

    expect(peek.status).toBe(404);
    expect(peek.body.error.code).toBe('NOT_FOUND');
  });
});
