import { memberRoles, rolePermissions, roles, withTenant } from '@fixflow/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp } from '../../../test/helpers/app.js';
import { startTestDatabase, type TestDatabase } from '../../../test/helpers/database.js';
import { FakeRedis } from '../../../test/helpers/fake-redis.js';
import { createTenantFlow, type TestAgent } from '../../../test/helpers/tenant-flow.js';
import { InMemoryEmailQueue } from '../../lib/email-queue.js';
import { AuthService } from '../auth/service.js';
import { SessionCookie } from '../auth/session-cookie.js';
import { SessionStore } from '../auth/session-store.js';
import { MembershipService } from '../memberships/service.js';
import { OrganizationService } from '../organizations/service.js';
import { SlaService } from '../sla/service.js';

import { RoleService } from './service.js';

/**
 * Role management over HTTP (P10-T1).
 *
 * Four rules are what this file exists to prove, and each one is a decision:
 *
 *  1. **A system role is read-only** (edgeCases Q22). The six shipped roles can be
 *     duplicated, never renamed, re-granted or disabled — otherwise a tenant can
 *     delete the role that administers its own workspace.
 *  2. **Nobody grants what they do not hold** (edgeCases Q21). The permission
 *     matrix is checked against the actor's *effective* set, so a role editor
 *     cannot hand out a capability they were never given.
 *  3. **An edit lands on the member's next request.** No permission cache: the
 *     guards reload grants per request, which is what makes a revoked capability
 *     stop working without a re-login (edgeCases Q20).
 *  4. **Deny wins, and a disabled role is inert** (edgeCases Q19, Q18). Both are
 *     proven through the queue endpoint, because the interesting question is what
 *     the member can *do*, not what the matrix renders.
 */
const APP_ORIGIN = 'https://app.fixflow.test';
/** The catalogue size: nineteen capabilities, twenty since P10-T3's `organization.manage`. */
const ALL_PERMISSIONS = 20;

describe('roles', () => {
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
        roles: new RoleService({ db: tdb.db }),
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

  /** A tenant and its administrator. */
  async function fixture(suffix = 'acme') {
    const adminAgent = await flow.signIn(`admin-${suffix}@example.test`);
    const organizationId = await flow.createTenant(adminAgent, suffix);
    return { adminAgent, organizationId };
  }

  /**
   * A second person in the tenant, approved into `roleId` (or the default
   * resident role when it is omitted).
   */
  async function addMember(
    adminAgent: TestAgent,
    organizationId: string,
    email: string,
    roleId?: string,
  ): Promise<{ agent: TestAgent; membershipId: string }> {
    const agent = await flow.signIn(email);
    const joined = await agent.post('/api/v1/memberships/join').send({ organizationId });
    expect(joined.status).toBe(202);
    const membershipId = await flow.getMembershipId(agent);

    const approved = await adminAgent
      .post(`/api/v1/organizations/${organizationId}/members/${membershipId}/approve`)
      .send(roleId === undefined ? {} : { roleId });
    expect(approved.status).toBe(200);

    return { agent, membershipId };
  }

  /** The id of one of the tenant's system roles, by its stable key. */
  async function systemRoleId(adminAgent: TestAgent, organizationId: string, key: string) {
    const listed = await adminAgent.get(`/api/v1/organizations/${organizationId}/roles`);
    expect(listed.status).toBe(200);
    const role = (listed.body.data as Array<{ id: string; systemKey: string | null }>).find(
      (row) => row.systemKey === key,
    );
    if (role === undefined) throw new Error(`no ${key} role in the tenant`);
    return role.id;
  }

  /** Creates a custom role and returns it. */
  async function createRole(
    adminAgent: TestAgent,
    organizationId: string,
    body: Record<string, unknown>,
  ) {
    const created = await adminAgent
      .post(`/api/v1/organizations/${organizationId}/roles`)
      .send(body);
    expect(created.status).toBe(201);
    return created.body.role as {
      id: string;
      name: string;
      isSystem: boolean;
      systemKey: string | null;
      grants: Array<{ permission: string; effect: string }>;
    };
  }

  it('lists the six shipped roles with their grants, and the permission catalogue', async () => {
    const f = await fixture();

    const response = await f.adminAgent.get(`/api/v1/organizations/${f.organizationId}/roles`);

    expect(response.status).toBe(200);
    const data = response.body.data as Array<{
      name: string;
      systemKey: string | null;
      isSystem: boolean;
      memberCount: number;
      grants: Array<{ permission: string; effect: string }>;
    }>;

    expect(data).toHaveLength(6);
    expect(data.map((role) => role.systemKey).sort()).toEqual([
      'employee',
      'manager',
      'org_admin',
      'resident',
      'technician',
      'vendor',
    ]);

    // The administrator's role carries every capability, and the creator is its
    // only holder — the count is what a disable warning reads.
    const admin = data.find((role) => role.systemKey === 'org_admin');
    expect(admin?.grants).toHaveLength(ALL_PERMISSIONS);
    expect(admin?.grants.every((grant) => grant.effect === 'allow')).toBe(true);
    expect(admin?.memberCount).toBe(1);

    // The matrix cannot be built from the roles alone: the catalogue is the list
    // of permissions that exist, including the ones no role holds yet.
    expect(response.body.catalog).toHaveLength(ALL_PERMISSIONS);
    expect(response.body.catalog).toContain('request.create');
  });

  it('refuses the roster to a member without role.manage', async () => {
    const f = await fixture();
    const resident = await addMember(f.adminAgent, f.organizationId, 'resident@example.test');

    const response = await resident.agent.get(`/api/v1/organizations/${f.organizationId}/roles`);

    // The 403 code, not the message: the UI maps codes to its own copy.
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('FORBIDDEN');
  });

  it('refuses a role write from a member who lacks role.manage', async () => {
    const f = await fixture();
    const managerRoleId = await systemRoleId(f.adminAgent, f.organizationId, 'manager');
    const manager = await addMember(
      f.adminAgent,
      f.organizationId,
      'manager@example.test',
      managerRoleId,
    );

    // The shipped manager role runs the queue and the reports; the authority model
    // is not part of that job, so the write door is closed to it as well as the read.
    const response = await manager.agent
      .post(`/api/v1/organizations/${f.organizationId}/roles`)
      .send({ name: 'Finance', grants: [] });

    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('FORBIDDEN');
  });

  it('duplicates a system role into an editable custom role carrying the same grants', async () => {
    const f = await fixture();
    const residentRoleId = await systemRoleId(f.adminAgent, f.organizationId, 'resident');

    const duplicated = await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/roles/${residentRoleId}/duplicate`)
      .send({ name: 'Senior resident' });

    expect(duplicated.status).toBe(201);
    const copy = duplicated.body.role as {
      id: string;
      isSystem: boolean;
      systemKey: string | null;
      grants: Array<{ permission: string; effect: string }>;
    };
    expect(copy.isSystem).toBe(false);
    expect(copy.systemKey).toBeNull();
    // The copy starts from the source's matrix, which is why duplicating is the
    // supported way to "change" a system role (Q22).
    expect(copy.grants.map((grant) => grant.permission).sort()).toEqual([
      'request.cancel',
      'request.create',
      'request.view_own',
    ]);

    // The copy is editable…
    const edited = await f.adminAgent
      .patch(`/api/v1/organizations/${f.organizationId}/roles/${copy.id}`)
      .send({ description: 'Owns the building’s own queue.' });
    expect(edited.status).toBe(200);
    expect(edited.body.role.description).toBe('Owns the building’s own queue.');

    // …and the original is not.
    const refused = await f.adminAgent
      .patch(`/api/v1/organizations/${f.organizationId}/roles/${residentRoleId}`)
      .send({ name: 'Residents' });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('SYSTEM_ROLE');
  });

  it('refuses to create a role granting a permission the caller does not hold', async () => {
    const f = await fixture();

    // An actor who may edit roles but holds nothing else: exactly the shape of a
    // delegated role editor, and exactly the one that must not escalate (Q21).
    const editorRole = await createRole(f.adminAgent, f.organizationId, {
      name: 'Role editor',
      grants: [{ permission: 'role.manage', effect: 'allow' }],
    });
    const editor = await addMember(
      f.adminAgent,
      f.organizationId,
      'editor@example.test',
      editorRole.id,
    );

    const escalation = await editor.agent
      .post(`/api/v1/organizations/${f.organizationId}/roles`)
      .send({
        name: 'Finance',
        grants: [{ permission: 'invoice.manage', effect: 'allow' }],
      });

    expect(escalation.status).toBe(403);
    expect(escalation.body.error.code).toBe('PERMISSION_NOT_HELD');
    // The details name the capability, so an operator can fix the actor's roles
    // instead of guessing which line was refused.
    expect(JSON.stringify(escalation.body.error.details)).toContain('invoice.manage');

    // A deny is a decision about a permission too: somebody who does not hold
    // `invoice.manage` cannot take it away from the people who do.
    const denyByStealth = await editor.agent
      .post(`/api/v1/organizations/${f.organizationId}/roles`)
      .send({
        name: 'No invoices',
        grants: [{ permission: 'invoice.manage', effect: 'deny' }],
      });
    expect(denyByStealth.status).toBe(403);

    // The control case: the same actor may hand out what they do hold.
    const allowed = await editor.agent
      .post(`/api/v1/organizations/${f.organizationId}/roles`)
      .send({ name: 'Role editors', grants: [{ permission: 'role.manage', effect: 'allow' }] });
    expect(allowed.status).toBe(201);
  });

  it('applies an edited matrix to the holder’s next request', async () => {
    const f = await fixture();

    const queueReader = await createRole(f.adminAgent, f.organizationId, {
      name: 'Queue reader',
      grants: [
        { permission: 'request.view_all', effect: 'allow' },
        { permission: 'report.view', effect: 'allow' },
      ],
    });
    const member = await addMember(
      f.adminAgent,
      f.organizationId,
      'reader@example.test',
      queueReader.id,
    );

    // The overdue queue lists other people's requests, so it needs `view_all`.
    const before = await member.agent.get(`/api/v1/organizations/${f.organizationId}/sla/overdue`);
    expect(before.status).toBe(200);

    // One permission flipped to deny and one dropped: the matrix is replaced, not
    // merged, so a row the editor removed cannot keep granting anything.
    const edited = await f.adminAgent
      .patch(`/api/v1/organizations/${f.organizationId}/roles/${queueReader.id}`)
      .send({
        name: 'Queue reader (restricted)',
        grants: [{ permission: 'request.view_all', effect: 'deny' }],
      });
    expect(edited.status).toBe(200);
    expect(edited.body.role.grants).toEqual([{ permission: 'request.view_all', effect: 'deny' }]);

    const after = await member.agent.get(`/api/v1/organizations/${f.organizationId}/sla/overdue`);
    expect(after.status).toBe(403);
    expect(after.body.error.code).toBe('FORBIDDEN');
  });

  it('lets an explicit deny beat an allow granted by another role', async () => {
    const f = await fixture();

    const reader = await createRole(f.adminAgent, f.organizationId, {
      name: 'Queue reader',
      grants: [{ permission: 'request.view_all', effect: 'allow' }],
    });
    const member = await addMember(f.adminAgent, f.organizationId, 'dual@example.test', reader.id);

    expect(
      (await member.agent.get(`/api/v1/organizations/${f.organizationId}/sla/overdue`)).status,
    ).toBe(200);

    // A second role is inserted directly: assigning several roles over HTTP is
    // P10-T2's roster work, and this test is about the evaluator, not the roster.
    await withTenant(tdb.db, f.organizationId, async (tx) => {
      const [denier] = await tx
        .insert(roles)
        .values({ tenantId: f.organizationId, name: 'No queue access' })
        .returning({ id: roles.id });
      if (denier === undefined) throw new Error('seed: role insert returned no row');

      await tx.insert(rolePermissions).values({
        tenantId: f.organizationId,
        roleId: denier.id,
        permissionKey: 'request.view_all',
        effect: 'deny',
      });
      await tx.insert(memberRoles).values({
        tenantId: f.organizationId,
        memberId: member.membershipId,
        roleId: denier.id,
      });
    });

    const held = await member.agent.get(`/api/v1/organizations/${f.organizationId}/sla/overdue`);
    expect(held.status).toBe(403);
  });

  it('makes a disabled role inert while keeping it in the list', async () => {
    const f = await fixture();

    const reader = await createRole(f.adminAgent, f.organizationId, {
      name: 'Queue reader',
      grants: [{ permission: 'request.view_all', effect: 'allow' }],
    });
    const member = await addMember(
      f.adminAgent,
      f.organizationId,
      'sleepy@example.test',
      reader.id,
    );

    const disabled = await f.adminAgent
      .patch(`/api/v1/organizations/${f.organizationId}/roles/${reader.id}`)
      .send({ isDisabled: true });
    expect(disabled.status).toBe(200);
    expect(disabled.body.role.isDisabled).toBe(true);

    // Inert means it grants nothing — not even the permissions it still lists.
    const response = await member.agent.get(
      `/api/v1/organizations/${f.organizationId}/sla/overdue`,
    );
    expect(response.status).toBe(403);

    // …and it stays visible, because rows still point at it and the history of who
    // could do what has to survive a temporary revoke (Q18).
    const listed = await f.adminAgent.get(`/api/v1/organizations/${f.organizationId}/roles`);
    const still = (listed.body.data as Array<{ id: string; grants: unknown[] }>).find(
      (row) => row.id === reader.id,
    );
    expect(still?.grants).toHaveLength(1);
  });

  it('refuses a name already used in the organization', async () => {
    const f = await fixture();
    await createRole(f.adminAgent, f.organizationId, { name: 'Night shift', grants: [] });

    const duplicate = await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/roles`)
      .send({ name: 'Night shift', grants: [] });

    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe('ROLE_NAME_TAKEN');
  });

  it('rejects an unknown permission key and a repeated one', async () => {
    const f = await fixture();

    const unknown = await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/roles`)
      .send({ name: 'Made up', grants: [{ permission: 'root.everything', effect: 'allow' }] });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error.code).toBe('VALIDATION_ERROR');

    // One permission appears once per role: the row is the primary key, so a
    // repeated key would be a 500 from the database instead of a 400 from the
    // contract, and only one of those tells the caller what is wrong.
    const repeated = await f.adminAgent
      .post(`/api/v1/organizations/${f.organizationId}/roles`)
      .send({
        name: 'Twice',
        grants: [
          { permission: 'request.create', effect: 'allow' },
          { permission: 'request.create', effect: 'deny' },
        ],
      });
    expect(repeated.status).toBe(400);
    expect(repeated.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('answers 404 for a role in another organization', async () => {
    const f = await fixture('acme');
    const other = await fixture('other');

    const listed = await other.adminAgent.get(
      `/api/v1/organizations/${other.organizationId}/roles`,
    );
    const foreignId = (listed.body.data as Array<{ id: string }>)[0]?.id as string;

    const response = await f.adminAgent
      .patch(`/api/v1/organizations/${f.organizationId}/roles/${foreignId}`)
      .send({ name: 'Hijacked' });

    // Not 403: the id does not exist *here*, and "forbidden" would confirm that it
    // exists somewhere.
    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('NOT_FOUND');
  });
});
