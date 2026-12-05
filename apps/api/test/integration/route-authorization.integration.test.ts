import { memberRoles } from '@fixflow/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { request } from '../helpers/app.js';
import { startTestDatabase, type TestDatabase } from '../helpers/database.js';
import { createFullTestApp, type FullTestApp } from '../helpers/full-app.js';

import type { TestAgent } from '../helpers/tenant-flow.js';
import type { Test } from 'supertest';

/**
 * The route-authorization sweep (P12-T2).
 *
 * Every module carries its own functional suite, but "a resident was refused" was
 * asserted module by module — and four modules had no such assertion at all. A
 * missing guard is not visible in a happy-path test: the route simply works for
 * the wrong caller. This suite mounts **every** module and asks the same two
 * questions of one representative guarded operation per module:
 *
 *  - no session → `401`, before any body is parsed or query run;
 *  - an active member with no roles → `403`, not an empty list or a 500.
 *
 * The self-service modules (auth, notifications) and the public directory are
 * listed separately with the answer that is correct for them. The functional
 * happy paths stay in each module's own suite and are mapped in `project.md`.
 */
const NEXT_ID = '11111111-1111-7111-8111-111111111111';

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

interface GuardedRoute {
  module: string;
  method: Method;
  path: (organizationId: string) => string;
  permission: string;
}

const guarded: GuardedRoute[] = [
  {
    module: 'assets',
    method: 'post',
    path: (org) => `/api/v1/organizations/${org}/assets`,
    permission: 'asset.manage',
  },
  {
    module: 'attachments',
    method: 'post',
    path: (org) => `/api/v1/organizations/${org}/uploads/presign`,
    permission: 'request.create',
  },
  {
    module: 'billing',
    method: 'post',
    path: (org) => `/api/v1/organizations/${org}/invoices`,
    permission: 'invoice.manage',
  },
  {
    module: 'categories',
    method: 'post',
    path: (org) => `/api/v1/organizations/${org}/categories`,
    permission: 'category.manage',
  },
  {
    module: 'maintenance',
    method: 'post',
    path: (org) => `/api/v1/organizations/${org}/maintenance-requests/${NEXT_ID}/status`,
    permission: 'request.assign',
  },
  {
    module: 'memberships',
    method: 'get',
    path: (org) => `/api/v1/organizations/${org}/members`,
    permission: 'member.manage',
  },
  {
    module: 'organization-settings',
    method: 'patch',
    path: (org) => `/api/v1/organizations/${org}/settings`,
    permission: 'organization.manage',
  },
  {
    module: 'preventive',
    method: 'post',
    path: (org) => `/api/v1/organizations/${org}/preventive-schedules`,
    permission: 'preventive.manage',
  },
  {
    module: 'properties',
    method: 'post',
    path: (org) => `/api/v1/organizations/${org}/properties`,
    permission: 'property.manage',
  },
  {
    module: 'reports',
    method: 'get',
    path: (org) => `/api/v1/organizations/${org}/dashboard`,
    permission: 'report.view',
  },
  {
    module: 'roles',
    method: 'get',
    path: (org) => `/api/v1/organizations/${org}/roles`,
    permission: 'role.manage',
  },
  {
    module: 'sla',
    method: 'post',
    path: (org) => `/api/v1/organizations/${org}/sla/policies`,
    permission: 'sla.manage',
  },
  {
    module: 'vendors',
    method: 'post',
    path: (org) => `/api/v1/organizations/${org}/vendors`,
    permission: 'vendor.manage',
  },
  {
    module: 'work-orders',
    method: 'post',
    path: (org) => `/api/v1/organizations/${org}/maintenance-requests/${NEXT_ID}/work-orders`,
    permission: 'request.assign',
  },
];

function attempt(client: TestAgent, method: Method, url: string): Test {
  switch (method) {
    case 'get':
      return client.get(url);
    case 'post':
      return client.post(url).send({});
    case 'put':
      return client.put(url).send({});
    case 'patch':
      return client.patch(url).send({});
    case 'delete':
      return client.delete(url).send({});
  }
}

describe('route authorization', () => {
  let tdb: TestDatabase;
  let stack: FullTestApp;
  let anonymous: TestAgent;
  let nobody: TestAgent;
  let organizationId: string;
  let nobodyEmail: string;

  beforeAll(async () => {
    tdb = await startTestDatabase();
  }, 180_000);

  afterAll(async () => {
    await tdb.close();
  });

  beforeEach(async () => {
    await tdb.truncateAll();
    stack = createFullTestApp(tdb.db);

    const admin = await stack.flow.signIn(`authz-admin-${Date.now()}@example.test`);
    organizationId = await stack.flow.createTenant(admin, `authz-${Date.now()}`);

    nobodyEmail = `authz-nobody-${Date.now()}@example.test`;
    const member = await stack.flow.addResident(admin, organizationId, nobodyEmail);
    nobody = member.agent;

    // The shipped resident role can report a request; this member must hold
    // nothing at all, else `request.create` would legitimately pass.
    await tdb.db.delete(memberRoles).where(eq(memberRoles.memberId, member.membershipId));

    anonymous = request.agent(stack.app);
  });

  it.each(guarded)(
    '$module refuses an anonymous caller with 401 and a permissionless member with 403 ($permission)',
    async ({ method, path }) => {
      const url = path(organizationId);

      const unauthenticated = await attempt(anonymous, method, url);
      expect(unauthenticated.status).toBe(401);
      expect(unauthenticated.body.error.code).toMatch(/UNAUTHORIZED|SESSION_EXPIRED/);

      const denied = await attempt(nobody, method, url);
      expect(denied.status).toBe(403);
      expect(denied.body.error.code).toBe('FORBIDDEN');
    },
  );

  it('refuses the invitation list without a session and invitation creation without member.manage', async () => {
    // The list asks for the session first, so an anonymous caller never reaches a
    // query. Creation parses the body first by design; a valid body is sent so the
    // answer is the permission decision, not a validation error.
    const list = await anonymous.get(`/api/v1/organizations/${organizationId}/invitations`);
    expect(list.status).toBe(401);

    const create = await nobody
      .post(`/api/v1/organizations/${organizationId}/invitations`)
      .send({ email: 'invitee@example.test', roleId: NEXT_ID });
    expect(create.status).toBe(403);
    expect(create.body.error.code).toBe('FORBIDDEN');
  });

  it('keeps auth self-service: /auth/me needs a session but no tenant permission', async () => {
    const unauthenticated = await anonymous.get('/api/v1/auth/me');
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.body.error.code).toMatch(/UNAUTHORIZED|SESSION_EXPIRED/);

    const self = await nobody.get('/api/v1/auth/me');
    expect(self.status).toBe(200);
    expect(self.body.email).toBe(nobodyEmail);
  });

  it('keeps notifications self-service: an own inbox needs a session, not a permission', async () => {
    const url = `/api/v1/organizations/${organizationId}/me/notifications`;

    const unauthenticated = await anonymous.get(url);
    expect(unauthenticated.status).toBe(401);

    const own = await nobody.get(url);
    expect(own.status).toBe(200);
    expect(own.body.data).toEqual([]);
  });

  it('keeps the organization directory public and tenant creation authenticated', async () => {
    const directory = await anonymous.get('/api/v1/organizations/search?q=authz');
    expect(directory.status).toBe(200);

    const create = await anonymous.post('/api/v1/organizations').send({
      name: 'Anonymous Org',
      slug: 'anonymous-org',
    });
    expect(create.status).toBe(401);
    expect(create.body.error.code).toMatch(/UNAUTHORIZED|SESSION_EXPIRED/);
  });
});
