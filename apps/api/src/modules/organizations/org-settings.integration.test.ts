import {
  createDatabase,
  listExpiredOrganizationIds,
  purgeOrganizations,
  requestAttachments,
  tenantStorageKeys,
  withTenant,
} from '@fixflow/db';
import { InMemoryStorageDriver } from '@fixflow/shared/storage';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp } from '../../../test/helpers/app.js';
import { startTestDatabase, type TestDatabase } from '../../../test/helpers/database.js';
import { FakeRedis } from '../../../test/helpers/fake-redis.js';
import { InMemoryEmailQueue } from '../../lib/email-queue.js';
import { AuthService } from '../auth/service.js';
import { SessionCookie } from '../auth/session-cookie.js';
import { SessionStore } from '../auth/session-store.js';
import { MembershipService } from '../memberships/service.js';
import { OrganizationService } from '../organizations/service.js';
import { OrganizationSettingsService } from '../organizations/settings.js';

/**
 * Organization settings, rename and deletion (P10-T3).
 *
 * Over real HTTP and against the real schema: the `organizations.slug` unique
 * index, the `slug_history` reservation, the forced tenant isolation policy that
 * decides whether a delete is allowed, and the cascade that makes one delete the
 * whole purge are all things a fake repository would let be wrong.
 *
 * The plan's three cases are here — a slug change reserves the old handle and
 * redirects, deletion ends access immediately while the data waits, and the purge
 * removes the rows **and** the stored objects — plus the permission boundary,
 * because `organization.manage` is the only capability that can make a workspace
 * disappear.
 */
const APP_ORIGIN = 'https://app.fixflow.test';

describe('organization settings', () => {
  const PASSWORD = 'correct horse battery';
  const DAY_MS = 24 * 60 * 60 * 1000;

  let tdb: TestDatabase;
  let sessions: SessionStore;
  let emailQueue: InMemoryEmailQueue;
  let auth: AuthService;
  let organizationsService: OrganizationService;
  let members: MembershipService;
  let settings: OrganizationSettingsService;
  let storage: InMemoryStorageDriver;
  let app: ReturnType<typeof createTestApp>;

  beforeAll(async () => {
    tdb = await startTestDatabase();
  }, 180_000);

  afterAll(async () => {
    await tdb.close();
  });

  beforeEach(async () => {
    await tdb.truncateAll();
    emailQueue = new InMemoryEmailQueue();
    sessions = new SessionStore(new FakeRedis(), { ttlSeconds: 3_600 });
    storage = new InMemoryStorageDriver();
    organizationsService = new OrganizationService({ db: tdb.db, sessions });
    members = new MembershipService({
      db: tdb.db,
      sessions,
      emailQueue,
      webBaseUrl: APP_ORIGIN,
    });
    settings = new OrganizationSettingsService({ db: tdb.db, sessions });
    auth = new AuthService({ db: tdb.db, emailQueue, sessions, webBaseUrl: APP_ORIGIN });

    app = createTestApp({
      env: { corsOrigins: [APP_ORIGIN] },
      dependencies: {
        auth,
        organizations: organizationsService,
        organizationSettings: settings,
        memberships: members,
        sessionCookie: new SessionCookie({
          name: 'ff_session',
          secret: 'test-session-secret-at-least-32-characters',
          secure: false,
          maxAgeSeconds: 3_600,
        }),
      },
      enableDocs: false,
    });
  });

  /** Registers, verifies, and signs in — returning an agent that keeps cookies. */
  async function signedInAgent(email: string): Promise<ReturnType<typeof request.agent>> {
    await request(app)
      .post('/api/v1/auth/register')
      .send({ name: `User ${email}`, email, password: PASSWORD, locale: 'en' });
    const [message] = emailQueue.ofTemplate('verify-email').slice(-1);
    await request(app)
      .post('/api/v1/auth/verify-email')
      .send({ token: new URL(message?.data['verifyUrl'] ?? '').searchParams.get('token') });

    const agent = request.agent(app);
    await agent.post('/api/v1/auth/login').send({ email, password: PASSWORD });
    return agent;
  }

  interface Tenant {
    agent: ReturnType<typeof request.agent>;
    id: string;
    membershipId: string;
    slug: string;
  }

  /** A signed-in administrator with a tenant of their own. */
  async function tenantOf(email: string, slug = 'al-nile-tower'): Promise<Tenant> {
    const agent = await signedInAgent(email);
    const created = await agent.post('/api/v1/organizations').send({ name: 'Al Nile Tower', slug });
    if (created.status !== 201) throw new Error(`create tenant: ${created.status}`);

    return {
      agent,
      id: created.body.organization.id as string,
      membershipId: created.body.membershipId as string,
      slug,
    };
  }

  it('reads the documented defaults of a tenant that was never configured', async () => {
    const tenant = await tenantOf('admin@example.test');

    const response = await tenant.agent.get(`/api/v1/organizations/${tenant.id}/settings`);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      id: tenant.id,
      name: 'Al Nile Tower',
      slug: 'al-nile-tower',
      timezone: 'Africa/Cairo',
      defaultLocale: 'ar',
      joinApprovalRequired: true,
      autoAssignWorkOrders: false,
      maxOpenWorkOrdersPerTechnician: 10,
    });
  });

  it('applies a patch and keeps the settings it did not mention', async () => {
    const tenant = await tenantOf('admin@example.test');

    const response = await tenant.agent.patch(`/api/v1/organizations/${tenant.id}/settings`).send({
      name: 'Nile Facilities',
      timezone: 'Europe/London',
      autoAssignWorkOrders: true,
      maxOpenWorkOrdersPerTechnician: 4,
    });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      name: 'Nile Facilities',
      timezone: 'Europe/London',
      autoAssignWorkOrders: true,
      maxOpenWorkOrdersPerTechnician: 4,
      // Untouched keys keep their value rather than being reset by the patch.
      defaultLocale: 'ar',
      joinApprovalRequired: true,
    });

    // The public directory follows the rename, or a search result would point at a
    // workspace by a name it no longer uses.
    const search = await request(app).get('/api/v1/organizations/search?q=nile%20facilities');
    expect(search.body.results).toEqual([
      { id: tenant.id, name: 'Nile Facilities', slug: 'al-nile-tower' },
    ]);
  });

  it('reserves the old slug when the handle changes, and redirects from it', async () => {
    const tenant = await tenantOf('admin@example.test');

    const renamed = await tenant.agent
      .patch(`/api/v1/organizations/${tenant.id}/settings`)
      .send({ slug: 'nile-facilities' });

    expect(renamed.status).toBe(200);
    expect(renamed.body.slug).toBe('nile-facilities');

    // The redirect: the old handle still answers, and says it was a redirect.
    const resolved = await request(app).get('/api/v1/organizations/resolve/al-nile-tower');
    expect(resolved.status).toBe(200);
    expect(resolved.body).toEqual({
      organization: { id: tenant.id, name: 'Al Nile Tower', slug: 'nile-facilities' },
      redirected: true,
    });

    // The live handle answers without the flag, so a client can tell them apart.
    const live = await request(app).get('/api/v1/organizations/resolve/nile-facilities');
    expect(live.body).toMatchObject({ redirected: false });

    // The reservation is real: a new tenant cannot take the retired handle, or the
    // old link would start pointing somewhere else.
    const other = await signedInAgent('other@example.test');
    const reused = await other
      .post('/api/v1/organizations')
      .send({ name: 'Impostor', slug: 'al-nile-tower' });

    expect(reused.status).toBe(409);
    expect(reused.body.error.code).toBe('SLUG_TAKEN');
  });

  it('refuses a slug a live organization already holds', async () => {
    await tenantOf('first@example.test', 'first-tower');
    const second = await tenantOf('second@example.test', 'second-tower');

    const response = await second.agent
      .patch(`/api/v1/organizations/${second.id}/settings`)
      .send({ slug: 'first-tower' });

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('SLUG_TAKEN');
  });

  it('refuses a time zone the runtime cannot format in', async () => {
    const tenant = await tenantOf('admin@example.test');

    const response = await tenant.agent
      .patch(`/api/v1/organizations/${tenant.id}/settings`)
      .send({ timezone: 'Cairo' });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
    expect(response.body.error.details).toEqual([expect.objectContaining({ path: 'timezone' })]);
  });

  it('requires organization.manage: a resident can neither read nor delete', async () => {
    const tenant = await tenantOf('admin@example.test');

    // A resident: joins, is approved, and holds the permissionless shipped role.
    const resident = await signedInAgent('resident@example.test');
    await resident.post('/api/v1/memberships/join').send({ organizationId: tenant.id });
    const me = await resident.get('/api/v1/memberships/me');
    const membershipId = me.body.data.membershipId as string;
    await tenant.agent
      .post(`/api/v1/organizations/${tenant.id}/members/${membershipId}/approve`)
      .send({});

    const read = await resident.get(`/api/v1/organizations/${tenant.id}/settings`);
    expect(read.status).toBe(403);
    expect(read.body.error.code).toBe('FORBIDDEN');

    const deleted = await resident.delete(`/api/v1/organizations/${tenant.id}`);
    expect(deleted.status).toBe(403);

    // And the tenant is untouched.
    const alive = await tdb.pool.query<{ count: number }>(
      'select count(*)::int as count from organizations where id = $1',
      [tenant.id],
    );
    expect(alive.rows[0]?.count).toBe(1);
  });

  it('lets a resident in immediately when the tenant turns approval off', async () => {
    const tenant = await tenantOf('admin@example.test');
    await tenant.agent
      .patch(`/api/v1/organizations/${tenant.id}/settings`)
      .send({ joinApprovalRequired: false });

    const resident = await signedInAgent('resident@example.test');
    const joined = await resident
      .post('/api/v1/memberships/join')
      .send({ organizationId: tenant.id });

    expect(joined.status).toBe(202);

    const me = await resident.get('/api/v1/memberships/me');
    expect(me.body.data.status).toBe('active');
    // Open enrolment still grants a role: the narrowest one that lets a resident
    // report an issue.
    expect(me.body.data.roles.map((role: { systemKey: string }) => role.systemKey)).toEqual([
      'resident',
    ]);

    // They are in — an active member without `organization.manage`, rather than a
    // pending one waiting for a decision.
    const settings = await resident.get(`/api/v1/organizations/${tenant.id}/settings`);
    expect(settings.status).toBe(403);
    expect(settings.body.error.code).toBe('FORBIDDEN');
  });

  it('ends access immediately on delete and keeps the data for the grace window', async () => {
    const tenant = await tenantOf('admin@example.test');
    const { rows } = await tdb.pool.query<{ id: string }>('select id from users where email = $1', [
      'admin@example.test',
    ]);
    const userId = rows[0]?.id ?? '';

    const deleted = await tenant.agent.delete(`/api/v1/organizations/${tenant.id}`);

    expect(deleted.status).toBe(200);
    expect(new Date(deleted.body.deletedAt).getTime()).toBeLessThanOrEqual(Date.now() + 1_000);
    // Thirty days from now, which is the window the purge job waits for.
    expect(new Date(deleted.body.purgeAfter).getTime()).toBeGreaterThan(Date.now() + 29 * DAY_MS);

    // The cookie survives; the session behind it does not.
    const after = await tenant.agent.get(`/api/v1/organizations/${tenant.id}/settings`);
    expect(after.status).toBe(401);

    // A brand-new session proves it is the tenant that closed, not the cookie.
    const fresh = await sessions.create({ userId });
    await expect(members.resolveTenantContext(fresh.id, tenant.id)).rejects.toMatchObject({
      code: 'ORGANIZATION_DELETED',
    });
    // `me` reports nothing rather than a workspace that cannot be opened, so the
    // shell offers the join screen instead of a 410 on every page.
    expect(await members.me(fresh.id)).toEqual({ data: null });

    // Unfindable and unjoinable: the directory row went with the deletion.
    const search = await request(app).get('/api/v1/organizations/search?q=nile');
    expect(search.body.results).toEqual([]);
    const joiner = await signedInAgent('joiner@example.test');
    const join = await joiner.post('/api/v1/memberships/join').send({ organizationId: tenant.id });
    expect(join.status).toBe(404);

    // The data is still there, untouched, waiting to be purged.
    const alive = await tdb.pool.query<{ count: number }>(
      'select count(*)::int as count from organizations where id = $1',
      [tenant.id],
    );
    expect(alive.rows[0]?.count).toBe(1);

    // A second deletion is refused rather than restarting the clock.
    await expect(
      settings.scheduleDeletion({
        tenantId: tenant.id,
        membershipId: tenant.membershipId,
        permissions: new Set(['organization.manage']),
      }),
    ).rejects.toMatchObject({ code: 'ORGANIZATION_DELETED' });
  });

  it('purges the tenant rows and its stored objects once the window closes', async () => {
    const tenant = await tenantOf('admin@example.test');
    const key = `tenants/${tenant.id}/photo.jpg`;

    // One attachment the tenant owns, with its bytes in storage — the row below is
    // the only record of where those bytes live.
    await storage.put(key, new Uint8Array([1, 2, 3]));
    await tdb.db.insert(requestAttachments).values({
      tenantId: tenant.id,
      uploadedByMemberId: tenant.membershipId,
      storageKey: key,
      originalName: 'photo.jpg',
      contentType: 'image/jpeg',
      byteSize: 3,
      status: 'pending',
    });

    await tenant.agent.delete(`/api/v1/organizations/${tenant.id}`);

    // Nothing is due yet: the grace window is still open.
    expect(await listExpiredOrganizationIds(tdb.db, new Date())).toEqual([]);

    // Thirty days later, expressed as the row a sweep would see.
    const later = new Date(Date.now() + 31 * DAY_MS);
    await tdb.pool.query('update organizations set deleted_grace_until = $2 where id = $1', [
      tenant.id,
      new Date(Date.now() - DAY_MS),
    ]);
    expect(
      await listExpiredOrganizationIds(tdb.db, later),
      'discovery after the grace window',
    ).toEqual([tenant.id]);

    /**
     * The worker's order, as the **runtime role**: RLS is strictly enforced for
     * `fixflow_app`, so this also proves the purge works in a deployment whose
     * owner is not a superuser — the local container's owner is one, which is how a
     * context-free delete can pass a test and still do nothing on Neon.
     */
    const appPool: Pool = new Pool({ connectionString: tdb.appConnectionString, max: 1 });
    const appDb = createDatabase(appPool);
    try {
      const keys = await withTenant(appDb, tenant.id, (tx) => tenantStorageKeys(tx, tenant.id));
      expect(keys, 'attachment keys as the runtime role').toEqual([key]);

      for (const stored of keys) await storage.delete(stored);

      expect(
        await purgeOrganizations(appDb, [tenant.id]),
        'the runtime role must be able to delete the tenant row',
      ).toEqual([tenant.id]);
    } finally {
      await appPool.end();
    }

    // Objects gone, and every tenant row cascaded away with the organization.
    expect(await storage.exists(key)).toBe(false);

    const remaining = await tdb.pool.query<Record<string, number>>(
      `select
         (select count(*)::int from organizations where id = $1) as organizations,
         (select count(*)::int from organization_members where tenant_id = $1) as members,
         (select count(*)::int from roles where tenant_id = $1) as roles,
         (select count(*)::int from request_attachments where tenant_id = $1) as attachments,
         (select count(*)::int from organization_directory where organization_id = $1) as directory,
         (select count(*)::int from slug_history where organization_id = $1) as slugs`,
      [tenant.id],
    );
    expect(remaining.rows[0]).toEqual({
      organizations: 0,
      members: 0,
      roles: 0,
      attachments: 0,
      directory: 0,
      slugs: 0,
    });

    // And the address stops resolving: the history cascaded with the tenant.
    const resolved = await request(app).get('/api/v1/organizations/resolve/al-nile-tower');
    expect(resolved.status).toBe(404);
  });

  it('keeps the tenants that are still inside their window', async () => {
    const doomed = await tenantOf('doomed@example.test', 'doomed-tower');
    const living = await tenantOf('living@example.test', 'living-tower');

    await doomed.agent.delete(`/api/v1/organizations/${doomed.id}`);

    const later = new Date(Date.now() + DAY_MS);
    expect(await listExpiredOrganizationIds(tdb.db, later)).toEqual([]);

    // Only the living tenant is still in the directory, and it is still reachable.
    const search = await request(app).get('/api/v1/organizations/search?q=tower');
    expect(search.body.results).toEqual([
      { id: living.id, name: 'Al Nile Tower', slug: 'living-tower' },
    ]);
    const settingsOfLiving = await living.agent.get(`/api/v1/organizations/${living.id}/settings`);
    expect(settingsOfLiving.status).toBe(200);
  });
});
