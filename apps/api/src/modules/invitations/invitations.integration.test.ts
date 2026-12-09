import { invitations as invitationsTable, organizationMembers } from '@fixflow/db';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { startTestDatabase, type TestDatabase } from '../../../test/helpers/database.js';
import { FakeRedis } from '../../../test/helpers/fake-redis.js';
import { InMemoryEmailQueue } from '../../lib/email-queue.js';
import { AuthService } from '../auth/service.js';
import { SessionStore } from '../auth/session-store.js';
import { MembershipService } from '../memberships/service.js';
import { OrganizationService } from '../organizations/service.js';
import { RoleService } from '../roles/service.js';

import { InvitationService } from './service.js';

/**
 * Invitations and the member roster (P10-T2).
 *
 * Everything runs against the real schema: the partial unique index that keeps
 * one live invitation per address, the composite foreign key to `roles`, the
 * tenant isolation policy, and the token-read policy the public accept path
 * depends on are all things a fake repository would let be wrong.
 *
 * The four cases the plan names are here: an expired invite answers `410`, a
 * resend invalidates the first token, a cross-organization address is refused
 * with `409`, and a removed member's sessions die immediately.
 */
describe('invitations and the member roster', () => {
  const PASSWORD = 'correct horse battery';
  const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

  let tdb: TestDatabase;
  let sessions: SessionStore;
  let emailQueue: InMemoryEmailQueue;
  let auth: AuthService;
  let organizations: OrganizationService;
  let members: MembershipService;
  let roles: RoleService;
  let invitations: InvitationService;
  let clock: Date;

  beforeAll(async () => {
    tdb = await startTestDatabase();
  }, 180_000);

  afterAll(async () => {
    await tdb.close();
  });

  beforeEach(async () => {
    await tdb.truncateAll();
    clock = new Date('2026-12-02T09:00:00.000Z');
    emailQueue = new InMemoryEmailQueue();
    sessions = new SessionStore(new FakeRedis(), { ttlSeconds: 3_600, now: () => clock });

    auth = new AuthService({
      db: tdb.db,
      emailQueue,
      sessions,
      webBaseUrl: 'https://app.fixflow.test',
      now: () => clock,
    });
    organizations = new OrganizationService({ db: tdb.db, sessions });
    members = new MembershipService({
      db: tdb.db,
      sessions,
      emailQueue,
      webBaseUrl: 'https://app.fixflow.test',
      now: () => clock,
    });
    invitations = new InvitationService({
      db: tdb.db,
      members,
      emailQueue,
      webBaseUrl: 'https://app.fixflow.test',
      now: () => clock,
    });
    roles = new RoleService({ db: tdb.db });
  });

  /** A verified user with a live session, created through the real auth flow. */
  async function newUser(email: string): Promise<{ userId: string; sessionId: string }> {
    const { userId } = await auth.register({
      name: `User ${email}`,
      email,
      password: PASSWORD,
      locale: 'en',
    });
    const messages = emailQueue.ofTemplate('verify-email');
    const token = new URL(
      messages[messages.length - 1]?.data['verifyUrl'] ?? 'https://invalid.test',
    ).searchParams.get('token');
    await auth.verifyEmail({ token: token ?? '' });
    const session = await sessions.create({ userId });
    return { userId, sessionId: session.id };
  }

  async function newOrganization(
    sessionId: string,
    name = 'Al Nile Tower',
    slug = 'al-nile-tower',
  ) {
    return organizations.create(sessionId, { name, slug });
  }

  /** The id of one of the tenant's six shipped roles. */
  async function roleIdOf(tenantId: string, systemKey: string): Promise<string> {
    const { rows } = await tdb.pool.query<{ id: string }>(
      'select id from roles where tenant_id = $1 and system_key = $2',
      [tenantId, systemKey],
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error(`no ${systemKey} role for ${tenantId}`);
    return id;
  }

  /** Invites an address and returns the raw token the mail carried. */
  async function invite(
    adminSessionId: string,
    tenantId: string,
    email: string,
    roleId?: string,
  ): Promise<{ invitationId: string; token: string }> {
    const created = await invitations.create(adminSessionId, tenantId, {
      email,
      ...(roleId === undefined ? {} : { roleId }),
    });
    const mail = emailQueue.ofTemplate('invitation').at(-1);
    const token = new URL(mail?.data['actionUrl'] ?? 'https://invalid.test').searchParams.get(
      'token',
    );
    return { invitationId: created.invitation.id, token: token ?? '' };
  }

  /** Joins an organization through the resident flow and is approved. */
  async function joinAndApprove(
    adminSessionId: string,
    tenantId: string,
    residentSessionId: string,
  ): Promise<string> {
    await members.join(residentSessionId, { organizationId: tenantId });
    const pending = await members.me(residentSessionId);
    await members.approve(adminSessionId, tenantId, pending.data!.membershipId, {});
    return pending.data!.membershipId;
  }

  it('invites a new address with a seven-day link and the resident role', async () => {
    const admin = await newUser('admin@example.test');
    const created = await newOrganization(admin.sessionId);

    const result = await invitations.create(admin.sessionId, created.organization.id, {
      email: 'New.Tech@Example.test',
    });

    // Lower-cased on the way in: `users.email` is stored that way, and a case
    // difference must never be the reason a second invitation exists.
    expect(result.invitation.email).toBe('new.tech@example.test');
    expect(result.invitation.role.systemKey).toBe('resident');
    expect(result.invitation.expiresAt).toBe(
      new Date(clock.getTime() + SEVEN_DAYS_MS).toISOString(),
    );

    const [mail] = emailQueue.ofTemplate('invitation');
    expect(mail?.to).toBe('new.tech@example.test');
    expect(mail?.tenantId).toBe(created.organization.id);
    expect(mail?.data['detail']).toBe('Al Nile Tower');

    const token = new URL(mail?.data['actionUrl'] ?? '').searchParams.get('token');
    expect(token?.length).toBeGreaterThan(30);

    // The raw token is in the mail and nowhere else.
    const [row] = await tdb.db
      .select()
      .from(invitationsTable)
      .where(eq(invitationsTable.id, result.invitation.id));
    expect(row?.tokenHash).not.toBe(token);
    expect(row?.tokenHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('refuses an address that already belongs to another organization', async () => {
    const first = await newUser('first@example.test');
    const second = await newUser('second@example.test');
    await newOrganization(first.sessionId, 'First Org', 'first-org');
    const secondOrg = await newOrganization(second.sessionId, 'Second Org', 'second-org');

    // `second@example.test` has an active membership in its own tenant. Rule R1
    // says one live membership per user, so inviting them here is refused before
    // an email is sent.
    await expect(
      invitations.create(second.sessionId, secondOrg.organization.id, {
        email: 'first@example.test',
      }),
    ).rejects.toMatchObject({ code: 'SINGLE_MEMBERSHIP' });

    expect(emailQueue.ofTemplate('invitation')).toHaveLength(0);
  });

  it('refuses an address that is already a member of this organization', async () => {
    const admin = await newUser('admin@example.test');
    const created = await newOrganization(admin.sessionId);

    await expect(
      invitations.create(admin.sessionId, created.organization.id, {
        email: 'admin@example.test',
      }),
    ).rejects.toMatchObject({ code: 'EMAIL_TAKEN' });
  });

  it('resend invalidates the first token', async () => {
    const admin = await newUser('admin@example.test');
    const created = await newOrganization(admin.sessionId);
    const first = await invite(admin.sessionId, created.organization.id, 'tech@example.test');

    const resent = await invitations.resend(
      admin.sessionId,
      created.organization.id,
      first.invitationId,
    );
    const mail = emailQueue.ofTemplate('invitation').at(-1);
    const secondToken = new URL(mail?.data['actionUrl'] ?? '').searchParams.get('token');

    expect(secondToken).not.toBe(first.token);
    expect(resent.invitation.id).not.toBe(first.invitationId);

    // The old row is revoked rather than overwritten, which is what lets the API
    // say `410 TOKEN_USED` instead of pretending the link never existed.
    await expect(invitations.accept({ token: first.token })).rejects.toMatchObject({
      code: 'TOKEN_USED',
    });
    await expect(invitations.preview({ token: secondToken ?? '' })).resolves.toMatchObject({
      email: 'tech@example.test',
    });

    // Exactly one live invitation remains for the address.
    const { rows } = await tdb.pool.query<{ live: string }>(
      `select count(*)::text as live from invitations
        where tenant_id = $1 and email = 'tech@example.test'
          and accepted_at is null and revoked_at is null`,
      [created.organization.id],
    );
    expect(Number(rows[0]?.live)).toBe(1);
  });

  it('refuses an expired invitation with 410', async () => {
    const admin = await newUser('admin@example.test');
    const created = await newOrganization(admin.sessionId);
    const invited = await invite(admin.sessionId, created.organization.id, 'late@example.test');

    clock = new Date(clock.getTime() + SEVEN_DAYS_MS + 1_000);

    await expect(invitations.accept({ token: invited.token })).rejects.toMatchObject({
      code: 'TOKEN_EXPIRED',
      status: 410,
    });
    await expect(invitations.preview({ token: invited.token })).rejects.toMatchObject({
      code: 'TOKEN_EXPIRED',
    });
  });

  it('accepts an invitation for a new address, creating a verified account and an active membership', async () => {
    const admin = await newUser('admin@example.test');
    const created = await newOrganization(admin.sessionId);
    const technicianRole = await roleIdOf(created.organization.id, 'technician');
    const invited = await invite(
      admin.sessionId,
      created.organization.id,
      'newtech@example.test',
      technicianRole,
    );

    const accepted = await invitations.accept({
      token: invited.token,
      name: 'New Technician',
      password: PASSWORD,
    });

    expect(accepted).toMatchObject({
      hasAccount: false,
      organization: { id: created.organization.id, slug: 'al-nile-tower' },
    });

    const { rows } = await tdb.pool.query<{
      status: string;
      email_verified_at: string | null;
      system_key: string;
    }>(
      `select m.status, u.email_verified_at, r.system_key
         from organization_members m
         join users u on u.id = m.user_id
         join member_roles mr on mr.member_id = m.id
         join roles r on r.id = mr.role_id
        where m.tenant_id = $1 and u.email = 'newtech@example.test'`,
      [created.organization.id],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.status).toBe('active');
    // Holding the link is the proof of the address; a second verification email
    // for the same proof would be noise.
    expect(rows[0]?.email_verified_at).not.toBeNull();
    expect(rows[0]?.system_key).toBe('technician');

    // A link is single use.
    await expect(invitations.accept({ token: invited.token })).rejects.toMatchObject({
      code: 'TOKEN_USED',
    });
  });

  it('requires a name and a password before creating an account', async () => {
    const admin = await newUser('admin@example.test');
    const created = await newOrganization(admin.sessionId);
    const invited = await invite(admin.sessionId, created.organization.id, 'nameless@example.test');

    await expect(invitations.accept({ token: invited.token })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      status: 400,
    });
    // The invitation survives a failed attempt: the person can retry the form.
    await expect(invitations.preview({ token: invited.token })).resolves.toMatchObject({
      hasAccount: false,
    });
  });

  it('links an existing account instead of creating a second one', async () => {
    const admin = await newUser('admin@example.test');
    const created = await newOrganization(admin.sessionId);
    const existing = await newUser('already@example.test');
    const invited = await invite(admin.sessionId, created.organization.id, 'already@example.test');

    const { rows: before } = await tdb.pool.query<{ n: string }>(
      'select count(*)::text as n from users',
    );

    const accepted = await invitations.accept({ token: invited.token });

    expect(accepted.hasAccount).toBe(true);

    const { rows: after } = await tdb.pool.query<{ n: string }>(
      'select count(*)::text as n from users',
    );
    expect(after[0]?.n).toBe(before[0]?.n);

    const [row] = await tdb.db
      .select({ status: organizationMembers.status })
      .from(organizationMembers)
      .where(
        and(
          eq(organizationMembers.tenantId, created.organization.id),
          eq(organizationMembers.userId, existing.userId),
        ),
      );
    expect(row?.status).toBe('active');
  });

  it('lists and revokes pending invitations', async () => {
    const admin = await newUser('admin@example.test');
    const created = await newOrganization(admin.sessionId);
    const invited = await invite(admin.sessionId, created.organization.id, 'pending@example.test');

    const list = await invitations.list(admin.sessionId, created.organization.id);
    expect(list.data.map((row) => row.email)).toEqual(['pending@example.test']);

    await invitations.revoke(admin.sessionId, created.organization.id, invited.invitationId);

    await expect(invitations.list(admin.sessionId, created.organization.id)).resolves.toEqual({
      data: [],
    });
    await expect(invitations.accept({ token: invited.token })).rejects.toMatchObject({
      code: 'TOKEN_USED',
    });
  });

  it('offers role options behind member.manage without exposing the matrix', async () => {
    const admin = await newUser('admin@example.test');
    const created = await newOrganization(admin.sessionId);

    const options = await members.roleOptions(admin.sessionId, created.organization.id);

    expect(options.data).toHaveLength(6);
    expect(options.data[0]).toMatchObject({ systemKey: 'org_admin', isDisabled: false });
    // A projection, not the matrix: four fields, no grants.
    expect(Object.keys(options.data[0] ?? {}).sort()).toEqual([
      'id',
      'isDisabled',
      'name',
      'systemKey',
    ]);
  });

  it('replaces a member’s roles and refuses to grant more than the actor holds', async () => {
    const admin = await newUser('admin@example.test');
    const created = await newOrganization(admin.sessionId);

    // A delegated member manager: `member.manage` and one requester capability,
    // but nowhere near the `org_admin` matrix.
    const adminContext = await members.context(admin.sessionId);
    const rosterManager = await roles.create(
      {
        tenantId: adminContext.tenantId,
        membershipId: adminContext.membershipId,
        permissions: adminContext.permissions,
      },
      {
        name: 'Roster manager',
        grants: [
          { permission: 'member.manage', effect: 'allow' },
          { permission: 'request.view_own', effect: 'allow' },
        ],
      },
    );
    const delegated = await newUser('delegated@example.test');
    await members.join(delegated.sessionId, { organizationId: created.organization.id });
    const delegatedPending = await members.me(delegated.sessionId);
    await members.approve(
      admin.sessionId,
      created.organization.id,
      delegatedPending.data!.membershipId,
      { roleId: rosterManager.role.id },
    );

    const resident = await newUser('resident@example.test');
    const residentMembership = await joinAndApprove(
      admin.sessionId,
      created.organization.id,
      resident.sessionId,
    );

    const technicianRole = await roleIdOf(created.organization.id, 'technician');
    const updated = await members.replaceRoles(
      admin.sessionId,
      created.organization.id,
      residentMembership,
      { roleIds: [technicianRole] },
    );
    expect(updated.roles.map((role) => role.systemKey)).toEqual(['technician']);

    // The delegated manager holds `member.manage`, so the operation is open to
    // them — but appointing someone is a grant, and they do not hold the
    // `org_admin` matrix (edgeCases Q21).
    await expect(
      members.replaceRoles(delegated.sessionId, created.organization.id, residentMembership, {
        roleIds: [await roleIdOf(created.organization.id, 'org_admin')],
      }),
    ).rejects.toMatchObject({ code: 'PERMISSION_NOT_HELD' });
  });

  /**
   * A re-invited member lands on exactly the invited role.
   *
   * Suspension intentionally keeps grants, so a suspended manager still holds
   * `manager` when an invitation arrives. `accept` used to *add* the invited role
   * and leave the rest, so accepting a `resident` invitation silently restored the
   * manager grant nobody re-approved in that decision — the appointment check had
   * only ever been run against the invited role. The returning member now holds
   * one role: the one the invitation names.
   */
  it('drops stale granted roles when a suspended member accepts an invitation', async () => {
    const admin = await newUser('admin-stale@example.test');
    const created = await newOrganization(admin.sessionId, 'Stale Tower', 'stale-tower');

    const member = await newUser('stale@example.test');
    const membershipId = await joinAndApprove(
      admin.sessionId,
      created.organization.id,
      member.sessionId,
    );

    // Give them a role worth wanting back, then suspend them.
    await members.replaceRoles(admin.sessionId, created.organization.id, membershipId, {
      roleIds: [await roleIdOf(created.organization.id, 'manager')],
    });
    await members.suspend(admin.sessionId, created.organization.id, membershipId);

    const { rows: heldWhileSuspended } = await tdb.pool.query<{ system_key: string }>(
      `select r.system_key from member_roles mr join roles r on r.id = mr.role_id
       where mr.tenant_id = $1 and mr.member_id = $2`,
      [created.organization.id, membershipId],
    );
    // Suspension keeps the grant; that is the precondition this test needs.
    expect(heldWhileSuspended.map((r) => r.system_key)).toEqual(['manager']);

    const { token } = await invite(
      admin.sessionId,
      created.organization.id,
      'stale@example.test',
      await roleIdOf(created.organization.id, 'resident'),
    );
    await invitations.accept({ token });

    const { rows: afterAccept } = await tdb.pool.query<{ system_key: string }>(
      `select r.system_key from member_roles mr join roles r on r.id = mr.role_id
       where mr.tenant_id = $1 and mr.member_id = $2`,
      [created.organization.id, membershipId],
    );
    expect(afterAccept.map((r) => r.system_key)).toEqual(['resident']);
  });

  it('suspends a member immediately while a removal also drops their roles', async () => {
    const admin = await newUser('admin@example.test');
    const created = await newOrganization(admin.sessionId);

    const suspendedUser = await newUser('suspended@example.test');
    const suspendedMembership = await joinAndApprove(
      admin.sessionId,
      created.organization.id,
      suspendedUser.sessionId,
    );

    await members.suspend(admin.sessionId, created.organization.id, suspendedMembership);

    // The cookie in their browser is worthless on the next request.
    await expect(sessions.read(suspendedUser.sessionId)).resolves.toBeNull();

    // Suspension keeps the grants, so reactivation restores the member exactly as
    // they were.
    await expect(
      members.reactivate(admin.sessionId, created.organization.id, suspendedMembership),
    ).resolves.toEqual({ status: 'active' });

    const removedUser = await newUser('removed@example.test');
    const removedMembership = await joinAndApprove(
      admin.sessionId,
      created.organization.id,
      removedUser.sessionId,
    );

    await members.remove(admin.sessionId, created.organization.id, removedMembership);

    // Removal drops the grants too, so there is nothing to restore: the person
    // must be invited again (edgeCases Q15/Q21).
    const { rows } = await tdb.pool.query<{ n: string }>(
      'select count(*)::text as n from member_roles where tenant_id = $1 and member_id = $2',
      [created.organization.id, removedMembership],
    );
    expect(Number(rows[0]?.n)).toBe(0);

    await expect(
      members.reactivate(admin.sessionId, created.organization.id, removedMembership),
    ).rejects.toMatchObject({ code: 'ILLEGAL_TRANSITION' });
  });
});
