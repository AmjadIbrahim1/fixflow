import {
  memberRoles,
  organizationDirectory,
  organizationMembers,
  organizations,
  rolePermissions,
  roles,
  users,
  withTenant,
  withUser,
  type Database,
  type Transaction,
} from '@fixflow/db';
import {
  AppError,
  evaluatePermissions,
  readOrganizationSettings,
  type Locale,
  type PermissionEffect,
  type PermissionGrant,
  type PermissionKey,
  type RoleGrants,
} from '@fixflow/shared';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';

import { requireSession } from '../../lib/require-session.js';

import type { EmailQueue } from '../../lib/email-queue.js';
import type { RealtimeEmitter } from '../../realtime/emitter.js';
import type { SessionStore } from '../auth/session-store.js';
import type {
  ApproveMemberRequest,
  JoinRequest,
  MemberRolesResponse,
  MembershipActionResponse,
  MembershipStatus,
  MemberSummary,
  MyMembership,
  MyMembershipResponse,
  ReplaceMemberRolesRequest,
  RoleOptionsResponse,
} from '@fixflow/contracts';

/**
 * Membership: who belongs to a tenant, and what the request pipeline does with
 * them.
 *
 * The rules this file exists to enforce:
 *
 * - **R1 — one live membership per user.** `pending` and `active` both count;
 *   `suspended` does not, so someone who left can join elsewhere. Enforced here
 *   rather than with a `unique(user_id)` so the constraint can be relaxed when
 *   multi-tenant membership lands, without a destructive migration.
 * - **Nothing happens to a tenant without membership in it.** Every tenant-scoped
 *   operation loads the caller's membership row *and* its permissions first, and
 *   a pending member is told so (`MEMBERSHIP_PENDING`) instead of being treated
 *   as a stranger.
 * - **A decision is history.** Rejecting or removing sets `suspended` and keeps
 *   the row: work orders from a former member must still resolve to a person
 *   (edgeCases Q15), and a re-request flips the row back to `pending` instead of
 *   colliding with the unique constraint.
 * - **The last administrator cannot leave.** Removing the only active member who
 *   holds `org_admin` would leave a workspace nobody can administer (edgeCases
 *   Q14).
 */

/** What a resolved caller may do inside one tenant. */
export interface TenantContext {
  userId: string;
  tenantId: string;
  membershipId: string;
  permissions: ReadonlySet<PermissionKey>;
}

export interface MembershipServiceOptions {
  db: Database;
  sessions: SessionStore;
  emailQueue: EmailQueue;
  /** Where the links in membership emails point, e.g. `https://app.fixflow.test`. */
  webBaseUrl: string;
  now?: () => Date;
  /**
   * Drops the removed member's live sockets (P8-T4).
   *
   * A suspended membership is refused by every request, but a socket opened before
   * the removal would keep receiving its tenant's events until the tab closed —
   * a second door into the org that the cookie revocation does not close.
   * Optional so unit tests can build the service without a socket layer.
   */
  realtime?: RealtimeEmitter;
}

/**
 * The six shipped roles in product order.
 *
 * By `system_key` rather than by name: names are Arabic display strings, so a
 * name sort would present a different hierarchy in each locale and the role
 * picker would reorder itself when the operator switches language.
 */
const SYSTEM_ROLE_ORDER = sql`
  case ${roles.systemKey}
    when 'org_admin' then 0
    when 'manager' then 1
    when 'technician' then 2
    when 'employee' then 3
    when 'resident' then 4
    when 'vendor' then 5
    else 9
  end
`;

export class MembershipService {
  private readonly db: Database;
  private readonly sessions: SessionStore;
  private readonly emailQueue: EmailQueue;
  private readonly webBaseUrl: string;
  private readonly now: () => Date;
  private readonly realtime: RealtimeEmitter | undefined;

  constructor(options: MembershipServiceOptions) {
    this.db = options.db;
    this.sessions = options.sessions;
    this.emailQueue = options.emailQueue;
    this.webBaseUrl = options.webBaseUrl.replace(/\/+$/, '');
    this.now = options.now ?? (() => new Date());
    this.realtime = options.realtime;
  }

  /**
   * The caller's own membership, for the shell and the pending screen.
   *
   * `data: null` is a normal answer — a freshly verified user belongs to nothing
   * yet — so the client does not have to treat "no organization" as an error.
   */
  async me(sessionId: string | null): Promise<MyMembershipResponse> {
    const session = await requireSession(this.sessions, sessionId);

    const rows = await withUser(this.db, session.userId, (tx) =>
      tx
        .select({
          id: organizationMembers.id,
          tenantId: organizationMembers.tenantId,
          status: organizationMembers.status,
          joinedAt: organizationMembers.joinedAt,
        })
        .from(organizationMembers)
        .where(eq(organizationMembers.userId, session.userId)),
    );

    // A deleted organization keeps its membership rows until the purge job runs,
    // but it is no longer a workspace: the shell must not open into a tenant that
    // answers `410` to everything. Filtering here, by the public directory row
    // that deletion removes in the same transaction, is what keeps `me()` honest
    // without a tenant-scoped read (P10-T3).
    const liveTenantIds = await this.liveTenantIds(rows.map((row) => row.tenantId));
    const candidates = rows.filter((row) => liveTenantIds.has(row.tenantId));

    // An active membership wins over a pending one: a user who left a tenant and
    // asked to join another has both rows, and the shell must open the workspace
    // they actually belong to. A suspended row is reported last so the UI can say
    // "your request was not approved" instead of "you belong to nothing" — those
    // are different situations with different next steps.
    const chosen =
      candidates.find((row) => row.status === 'active') ??
      candidates.find((row) => row.status === 'pending') ??
      candidates.find((row) => row.status === 'suspended');
    if (!chosen) return { data: null };

    const [organization] = await this.db
      .select({
        id: organizationDirectory.organizationId,
        name: organizationDirectory.name,
        slug: organizationDirectory.slug,
      })
      .from(organizationDirectory)
      .where(eq(organizationDirectory.organizationId, chosen.tenantId))
      .limit(1);
    if (!organization) throw new AppError('NOT_FOUND', 404, 'المؤسسة لم تعد متاحة.');

    const held = await withTenant(this.db, chosen.tenantId, (tx) =>
      tx
        .select({ id: roles.id, name: roles.name, systemKey: roles.systemKey })
        .from(memberRoles)
        .innerJoin(
          roles,
          and(eq(roles.id, memberRoles.roleId), eq(roles.tenantId, memberRoles.tenantId)),
        )
        .where(and(eq(memberRoles.tenantId, chosen.tenantId), eq(memberRoles.memberId, chosen.id))),
    );

    const data: MyMembership = {
      membershipId: chosen.id,
      status: chosen.status as MyMembership['status'],
      organization,
      roles: held,
      joinedAt: chosen.joinedAt?.toISOString() ?? null,
    };

    return { data };
  }

  /**
   * The caller's tenant context: membership, tenant, and effective permissions.
   *
   * This is the function every future tenant-scoped module will call before it
   * touches a row (P3-T9 exposes it as middleware). It fails closed: no
   * membership is a 404, a pending one is `MEMBERSHIP_PENDING`, and a suspended
   * one is `MEMBERSHIP_REJECTED`.
   */
  async context(sessionId: string | null): Promise<TenantContext> {
    const session = await requireSession(this.sessions, sessionId);
    const tenantId = await this.resolveTenant(session.userId);
    return this.loadContext(session.userId, tenantId);
  }

  /**
   * Resolves the caller's context for a specific tenant, plus the session.
   *
   * Two callers: `GET /organizations/:id/members` (through the guard middleware)
   * and any service that needs to know who is acting before it writes. When no
   * tenant is given, the session's active tenant is used — which is what makes
   * the same guard work for both nested and top-level routes.
   */
  async resolveTenantContext(
    sessionId: string | null,
    tenantId?: string,
  ): Promise<{
    userId: string;
    sessionId: string;
    tenantId: string;
    membershipId: string;
    permissions: ReadonlySet<PermissionKey>;
  }> {
    const session = await requireSession(this.sessions, sessionId);
    const resolvedTenantId = tenantId ?? (await this.resolveTenant(session.userId));
    const context = await this.loadContext(session.userId, resolvedTenantId);

    return {
      userId: session.userId,
      sessionId: session.id,
      tenantId: context.tenantId,
      membershipId: context.membershipId,
      permissions: context.permissions,
    };
  }

  /**
   * The roster: every membership of this tenant with its holder and roles.
   *
   * Requires `member.manage` here as well as in the route's middleware. That is
   * not redundancy for its own sake: this method is also callable from a job or a
   * test, and an authorisation rule that only exists in HTTP is a rule that one
   * future caller can forget.
   */
  async listMembers(
    sessionId: string | null,
    tenantId: string,
  ): Promise<{ members: MemberSummary[] }> {
    const context = await this.resolveTenantContext(sessionId, tenantId);
    if (!context.permissions.has('member.manage')) {
      throw new AppError('FORBIDDEN', 403, 'تحتاج صلاحية إدارة الأعضاء لهذا الإجراء.');
    }

    const { memberRows, roleRows } = await withTenant(this.db, tenantId, async (tx) => {
      const members = await tx
        .select({
          membershipId: organizationMembers.id,
          userId: organizationMembers.userId,
          name: users.name,
          email: users.email,
          status: organizationMembers.status,
          joinedAt: organizationMembers.joinedAt,
        })
        .from(organizationMembers)
        .innerJoin(users, eq(users.id, organizationMembers.userId))
        .where(eq(organizationMembers.tenantId, tenantId))
        .orderBy(desc(organizationMembers.createdAt));

      const rolesHeld = await tx
        .select({
          memberId: memberRoles.memberId,
          id: roles.id,
          name: roles.name,
          systemKey: roles.systemKey,
        })
        .from(memberRoles)
        .innerJoin(
          roles,
          and(eq(roles.id, memberRoles.roleId), eq(roles.tenantId, memberRoles.tenantId)),
        )
        .where(eq(memberRoles.tenantId, tenantId));

      return { memberRows: members, roleRows: rolesHeld };
    });

    const rolesByMember = new Map<
      string,
      { id: string; name: string; systemKey: string | null }[]
    >();
    for (const row of roleRows) {
      const held = rolesByMember.get(row.memberId) ?? [];
      held.push({ id: row.id, name: row.name, systemKey: row.systemKey });
      rolesByMember.set(row.memberId, held);
    }

    return {
      members: memberRows.map((row) => ({
        membershipId: row.membershipId,
        userId: row.userId,
        name: row.name,
        email: row.email,
        status: row.status as MembershipStatus,
        joinedAt: row.joinedAt?.toISOString() ?? null,
        roles: rolesByMember.get(row.membershipId) ?? [],
      })),
    };
  }

  /**
   * Asks to join a tenant, and tells its managers.
   *
   * This is the one write a non-member is allowed to make, and it writes exactly
   * one row: theirs, as `pending`. The tenant id comes from the public directory
   * rather than from a trusted context, which is why the row it creates can only
   * ever be a request.
   */
  async join(sessionId: string | null, input: JoinRequest): Promise<void> {
    const session = await requireSession(this.sessions, sessionId);

    // The directory is the proof that the organization exists and is open to
    // joiners; reading it needs no tenant context.
    const [target] = await this.db
      .select({ name: organizationDirectory.name })
      .from(organizationDirectory)
      .where(eq(organizationDirectory.organizationId, input.organizationId))
      .limit(1);
    if (!target) {
      throw new AppError('NOT_FOUND', 404, 'المؤسسة غير موجودة.');
    }

    const mine = await withUser(this.db, session.userId, (tx) =>
      tx
        .select({
          tenantId: organizationMembers.tenantId,
          status: organizationMembers.status,
        })
        .from(organizationMembers)
        .where(eq(organizationMembers.userId, session.userId)),
    );

    // A suspended membership keeps its roles for an authorized reactivate
    // (edgeCases Q15/Q14), so self-service join must not flip it back active:
    // that would restore the old grants without a manager deciding to.
    const suspendedHere = mine.some(
      (row) => row.tenantId === input.organizationId && row.status === 'suspended',
    );
    if (suspendedHere) {
      throw new AppError(
        'FORBIDDEN',
        403,
        'عضويته في هذه المؤسسة موقوفة. تواصل مع مدير المؤسسة لإعادة تفعيلها.',
      );
    }

    if (mine.some((row) => row.status === 'pending' || row.status === 'active')) {
      throw new AppError(
        'SINGLE_MEMBERSHIP',
        409,
        'لديك عضوية أو طلب انضمام قائم بالفعل. لا يمكنك الانضمام إلى مؤسسة أخرى الآن.',
      );
    }

    const [person] = await this.db
      .select({ name: users.name, email: users.email, locale: users.locale })
      .from(users)
      .where(eq(users.id, session.userId))
      .limit(1);
    if (!person) {
      throw new AppError('SESSION_EXPIRED', 401, 'انتهت الجلسة. سجّل الدخول من جديد.');
    }

    const now = this.now();
    const { membershipId, managerEmails } = await withTenant(
      this.db,
      input.organizationId,
      async (tx) => {
        /**
         * The tenant's join policy (P10-T3). Read inside the tenant transaction
         * because `organizations` is RLS-protected, and read *before* the upsert so
         * the row is written in the state the policy asks for rather than flipped
         * afterwards — a second write would leave a window in which the person is
         * pending for no reason.
         */
        const [organization] = await tx
          .select({ settings: organizations.settings })
          .from(organizations)
          .where(eq(organizations.id, input.organizationId))
          .limit(1);
        const approvalRequired = readOrganizationSettings(
          organization?.settings,
        ).joinApprovalRequired;

        // Upsert, not insert: a previously rejected or removed person is
        // `suspended`, and the (tenant, user) unique constraint means a second row
        // is not an option. Asking again is a state transition, not a new record.
        const [membership] = await tx
          .insert(organizationMembers)
          .values({
            tenantId: input.organizationId,
            userId: session.userId,
            status: approvalRequired ? 'pending' : 'active',
            joinedAt: approvalRequired ? null : now,
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: [organizationMembers.tenantId, organizationMembers.userId],
            set: {
              status: approvalRequired ? 'pending' : 'active',
              joinedAt: approvalRequired ? null : now,
              updatedAt: now,
            },
          })
          .returning({ id: organizationMembers.id });

        if (!membership) throw new Error('join: upsert returned no membership');

        /**
         * Open enrolment still needs a role. Without one the person is an active
         * member who can do nothing at all — signed in, in the tenant, refused by
         * every route — which is a worse first day than waiting for approval. The
         * `resident` role is the narrowest of the six: report, read your own,
         * cancel your own.
         */
        if (!approvalRequired) {
          const [resident] = await tx
            .select({ id: roles.id })
            .from(roles)
            .where(
              and(
                eq(roles.tenantId, input.organizationId),
                eq(roles.systemKey, 'resident'),
                eq(roles.isDisabled, false),
              ),
            )
            .limit(1);

          if (resident !== undefined) {
            await tx
              .insert(memberRoles)
              .values({
                tenantId: input.organizationId,
                memberId: membership.id,
                roleId: resident.id,
              })
              .onConflictDoNothing();
          }

          // Nobody has a decision to make, so nobody is told about one.
          return {
            membershipId: membership.id,
            managerEmails: [] as Array<{ email: string; locale: string }>,
          };
        }

        // Everyone who can actually decide. Reading the grant table is the only
        // honest way to answer that: a member holding a custom role with
        // `member.manage` is a manager just as much as an org_admin is.
        const rows = await tx
          .select({ email: users.email, locale: users.locale })
          .from(memberRoles)
          .innerJoin(
            roles,
            and(eq(roles.id, memberRoles.roleId), eq(roles.tenantId, memberRoles.tenantId)),
          )
          .innerJoin(
            rolePermissions,
            and(eq(rolePermissions.roleId, roles.id), eq(rolePermissions.tenantId, roles.tenantId)),
          )
          .innerJoin(
            organizationMembers,
            and(
              eq(organizationMembers.id, memberRoles.memberId),
              eq(organizationMembers.tenantId, memberRoles.tenantId),
            ),
          )
          .innerJoin(users, eq(users.id, organizationMembers.userId))
          .where(
            and(
              eq(memberRoles.tenantId, input.organizationId),
              eq(rolePermissions.permissionKey, 'member.manage'),
              eq(rolePermissions.effect, 'allow'),
              eq(roles.isDisabled, false),
              eq(organizationMembers.status, 'active'),
            ),
          );

        // One mail per person, not per role that granted the permission.
        return {
          membershipId: membership.id,
          managerEmails: [...new Map(rows.map((row) => [row.email, row])).values()],
        };
      },
    );

    for (const manager of managerEmails) {
      await this.emailQueue.enqueue({
        tenantId: input.organizationId,
        to: manager.email,
        template: 'join-request',
        locale: manager.locale as Locale,
        // Re-asking after a rejection flips the same row back to pending; the
        // timestamp is the version that lets a second request send a second mail.
        entityId: membershipId,
        version: now.getTime(),
        data: {
          actionUrl: `${this.webBaseUrl}/app/settings`,
          detail: `${person.name} <${person.email}>`,
        },
      });
    }
  }

  /**
   * Approves a pending request and assigns a role.
   *
   * The default role is `resident` — the narrowest of the six shipped roles, and
   * the one that holds no permissions. Approving is a decision about *belonging*;
   * granting capabilities is a separate decision an admin should have to make.
   */
  async approve(
    sessionId: string | null,
    organizationId: string,
    membershipId: string,
    input: ApproveMemberRequest,
  ): Promise<MembershipActionResponse> {
    const session = await requireSession(this.sessions, sessionId);
    const actor = await this.requireManage(session.userId, organizationId);

    const now = this.now();
    const outcome = await withTenant(this.db, organizationId, async (tx) => {
      const target = await this.findTarget(tx, organizationId, membershipId);
      if (target.status !== 'pending') {
        throw new AppError('ILLEGAL_TRANSITION', 409, 'هذا الطلب لم يعد قيد المراجعة.');
      }

      const roleId = await this.resolveRoleId(tx, organizationId, input.roleId);
      await this.assertAppointmentAllowed(tx, organizationId, roleId, actor.permissions);

      await tx
        .update(organizationMembers)
        .set({ status: 'active', joinedAt: now, updatedAt: now })
        .where(
          and(
            eq(organizationMembers.tenantId, organizationId),
            eq(organizationMembers.id, membershipId),
          ),
        );

      // Idempotent: approving twice cannot duplicate the grant, and the composite
      // primary key is what enforces that rather than a guess about state.
      await tx
        .insert(memberRoles)
        .values({ tenantId: organizationId, memberId: target.id, roleId })
        .onConflictDoNothing();

      const [person] = await tx
        .select({ email: users.email, locale: users.locale })
        .from(users)
        .where(eq(users.id, target.userId))
        .limit(1);
      const [organization] = await tx
        .select({ name: organizations.name })
        .from(organizations)
        .where(eq(organizations.id, organizationId))
        .limit(1);

      return {
        email: person?.email,
        locale: (person?.locale ?? 'ar') as Locale,
        organizationName: organization?.name ?? '',
      };
    });

    if (outcome.email !== undefined) {
      await this.emailQueue.enqueue({
        tenantId: organizationId,
        to: outcome.email,
        template: 'join-approved',
        locale: outcome.locale,
        entityId: membershipId,
        version: now.getTime(),
        data: { actionUrl: `${this.webBaseUrl}/app`, detail: outcome.organizationName },
      });
    }

    return { status: 'active' };
  }

  /**
   * Refuses a pending request.
   *
   * The row becomes `suspended` rather than disappearing: the decision is part of
   * the membership's history, and keeping it means a later request can flip the
   * same row back to `pending` instead of tripping the (tenant, user) unique
   * constraint.
   */
  async reject(
    sessionId: string | null,
    organizationId: string,
    membershipId: string,
  ): Promise<MembershipActionResponse> {
    const session = await requireSession(this.sessions, sessionId);
    await this.requireManage(session.userId, organizationId);

    const now = this.now();
    const outcome = await withTenant(this.db, organizationId, async (tx) => {
      const target = await this.findTarget(tx, organizationId, membershipId);
      if (target.status !== 'pending') {
        throw new AppError('ILLEGAL_TRANSITION', 409, 'هذا الطلب لم يعد قيد المراجعة.');
      }

      await tx
        .update(organizationMembers)
        .set({ status: 'suspended', joinedAt: null, updatedAt: now })
        .where(
          and(
            eq(organizationMembers.tenantId, organizationId),
            eq(organizationMembers.id, membershipId),
          ),
        );

      const [person] = await tx
        .select({ email: users.email, locale: users.locale })
        .from(users)
        .where(eq(users.id, target.userId))
        .limit(1);
      const [organization] = await tx
        .select({ name: organizations.name })
        .from(organizations)
        .where(eq(organizations.id, organizationId))
        .limit(1);

      return {
        email: person?.email,
        locale: (person?.locale ?? 'ar') as Locale,
        organizationName: organization?.name ?? '',
      };
    });

    if (outcome.email !== undefined) {
      await this.emailQueue.enqueue({
        tenantId: organizationId,
        to: outcome.email,
        template: 'join-rejected',
        locale: outcome.locale,
        entityId: membershipId,
        version: now.getTime(),
        data: { actionUrl: `${this.webBaseUrl}/join`, detail: outcome.organizationName },
      });
    }

    return { status: 'suspended' };
  }

  /**
   * Removes a member: suspend the row, end their sessions.
   *
   * Suspension rather than deletion is what keeps a former member *visible* —
   * their name must still resolve on the work orders they completed (edgeCases
   * Q15) — and destroying their sessions is what makes removal immediate instead
   * of seven days from now.
   */
  async remove(
    sessionId: string | null,
    organizationId: string,
    membershipId: string,
  ): Promise<void> {
    const session = await requireSession(this.sessions, sessionId);
    await this.requireManage(session.userId, organizationId);

    const now = this.now();
    const target = await withTenant(this.db, organizationId, async (tx) => {
      const found = await this.findTarget(tx, organizationId, membershipId);
      if (found.status !== 'active') {
        throw new AppError('ILLEGAL_TRANSITION', 409, 'هذه العضوية غير فعّالة.');
      }

      if (await this.holdsAdminRole(tx, organizationId, found.id)) {
        await this.assertNotLastAdmin(tx, organizationId, found.id);
      }

      await tx
        .update(organizationMembers)
        .set({ status: 'suspended', updatedAt: now })
        .where(
          and(
            eq(organizationMembers.tenantId, organizationId),
            eq(organizationMembers.id, membershipId),
          ),
        );

      /**
       * Their grants go with the access, not just their status.
       *
       * Approving is an upsert on `member_roles` and only ever *adds* one role, so a
       * removed member who asks to join again would be re-approved into the exact
       * grants they held before — `org_admin` included — without anybody deciding
       * that a second time. Removing the rows is what makes "removed" mean removed;
       * a re-approval then starts from the role the approver actually chose.
       */
      await tx
        .delete(memberRoles)
        .where(
          and(eq(memberRoles.tenantId, organizationId), eq(memberRoles.memberId, membershipId)),
        );

      return found;
    });

    // Redis cannot join the transaction, so this runs after the commit. The worst
    // case is one round-trip in which a suspended member still holds a live
    // cookie — every request in that window reads the row and refuses anyway.
    await this.sessions.destroyAllForUser(target.userId);
    // Same reasoning for the socket: it is a second door, and it must close too.
    this.realtime?.evictUser(target.userId);
  }

  /**
   * The slim role picker an invitation or approval dialog needs (P10-T1 §22.6).
   *
   * Deliberately *not* the matrix read: which permission a role carries is the
   * tenant's authority model and stays behind `role.manage`. A roster screen only
   * needs names and ids, so it gets a projection behind `member.manage` — the
   * capability it already requires to be on the screen at all.
   */
  async roleOptions(sessionId: string | null, tenantId: string): Promise<RoleOptionsResponse> {
    const session = await requireSession(this.sessions, sessionId);
    await this.requireManage(session.userId, tenantId);

    return withTenant(this.db, tenantId, async (tx) => {
      const rows = await tx
        .select({
          id: roles.id,
          name: roles.name,
          systemKey: roles.systemKey,
          isDisabled: roles.isDisabled,
        })
        .from(roles)
        .where(eq(roles.tenantId, tenantId))
        .orderBy(desc(roles.isSystem), SYSTEM_ROLE_ORDER, roles.name);

      return { data: rows };
    });
  }

  /**
   * Replaces the roles a member holds.
   *
   * Two guards, both from rules the role editor already follows:
   *
   *  - **Appointing someone is a grant** (edgeCases Q21). The actor must hold
   *    every permission the chosen roles carry, or `403 PERMISSION_NOT_HELD`.
   *    Without it a delegated roster manager could promote themselves through a
   *    second account, which is the escalation the rule exists to stop.
   *  - **The last administrator cannot lose the role** (edgeCases Q14). Taking
   *    `org_admin` away from the only holder leaves a workspace nobody can
   *    administer — the same reason removal refuses.
   */
  async replaceRoles(
    sessionId: string | null,
    organizationId: string,
    membershipId: string,
    input: ReplaceMemberRolesRequest,
  ): Promise<MemberRolesResponse> {
    const session = await requireSession(this.sessions, sessionId);
    const actor = await this.requireManage(session.userId, organizationId);

    const chosen = await withTenant(this.db, organizationId, async (tx) => {
      const target = await this.findTarget(tx, organizationId, membershipId);
      if (target.status !== 'active') {
        throw new AppError('ILLEGAL_TRANSITION', 409, 'لا يمكن تعديل أدوار عضوية غير فعّالة.');
      }

      const selected = await tx
        .select({
          id: roles.id,
          name: roles.name,
          systemKey: roles.systemKey,
        })
        .from(roles)
        .where(
          and(
            eq(roles.tenantId, organizationId),
            inArray(roles.id, input.roleIds),
            eq(roles.isDisabled, false),
          ),
        );

      // A short answer means at least one id is foreign, unknown, or disabled —
      // all three are the same refusal, and naming which would confirm the
      // existence of a row from another tenant.
      if (selected.length !== input.roleIds.length) {
        throw new AppError('NOT_FOUND', 404, 'أحد الأدوار غير موجود أو معطّل.');
      }

      const grants = await tx
        .select({ permission: rolePermissions.permissionKey })
        .from(rolePermissions)
        .where(
          and(
            eq(rolePermissions.tenantId, organizationId),
            inArray(rolePermissions.roleId, input.roleIds),
            eq(rolePermissions.effect, 'allow'),
          ),
        );

      const missing = [...new Set(grants.map((row) => row.permission))].filter(
        (permission) => !actor.permissions.has(permission as PermissionKey),
      );
      if (missing.length > 0) {
        throw new AppError(
          'PERMISSION_NOT_HELD',
          403,
          'لا يمكنك منح دور يحمل صلاحيات لا تملكها أنت.',
          missing.map((permission) => ({ path: 'roleIds', message: permission })),
        );
      }

      const keepsAdmin = selected.some((role) => role.systemKey === 'org_admin');
      if (!keepsAdmin && (await this.holdsAdminRole(tx, organizationId, membershipId))) {
        await this.assertNotLastAdmin(tx, organizationId, membershipId);
      }

      await tx
        .delete(memberRoles)
        .where(
          and(eq(memberRoles.tenantId, organizationId), eq(memberRoles.memberId, membershipId)),
        );
      await tx.insert(memberRoles).values(
        selected.map((role) => ({
          tenantId: organizationId,
          memberId: membershipId,
          roleId: role.id,
        })),
      );

      return { selected, userId: target.userId };
    });

    // A socket keeps the permission set it was handed at connect time, so a
    // demoted member would remain in the staff room until reconnect. REST
    // reloads grants on every request; the second door needs the connection
    // closed for the change to take effect now.
    this.realtime?.evictUser(chosen.userId);

    return {
      roles: chosen.selected.map(({ id, name, systemKey }) => ({ id, name, systemKey })),
    };
  }

  /**
   * Ends a member's access immediately, keeping their grants.
   *
   * The difference from `remove` is what a later reactivation restores: a
   * suspended member still holds the roles they were given, so `reactivate` puts
   * them back exactly as they were. A removed one holds nothing and has to be
   * invited again.
   */
  async suspend(
    sessionId: string | null,
    organizationId: string,
    membershipId: string,
  ): Promise<MembershipActionResponse> {
    const session = await requireSession(this.sessions, sessionId);
    await this.requireManage(session.userId, organizationId);

    const now = this.now();
    const target = await withTenant(this.db, organizationId, async (tx) => {
      const found = await this.findTarget(tx, organizationId, membershipId);
      if (found.status !== 'active') {
        throw new AppError('ILLEGAL_TRANSITION', 409, 'هذه العضوية غير فعّالة.');
      }

      // The same guard removal applies: suspending the only administrator locks
      // the workspace just as effectively (edgeCases Q14).
      if (await this.holdsAdminRole(tx, organizationId, found.id)) {
        await this.assertNotLastAdmin(tx, organizationId, found.id);
      }

      await tx
        .update(organizationMembers)
        .set({ status: 'suspended', updatedAt: now })
        .where(
          and(
            eq(organizationMembers.tenantId, organizationId),
            eq(organizationMembers.id, membershipId),
          ),
        );

      return found;
    });

    // Redis cannot join the transaction, so this runs after the commit. The worst
    // case is one round-trip in which a suspended member still holds a cookie —
    // every request in that window reads the row and refuses anyway.
    await this.sessions.destroyAllForUser(target.userId);
    this.realtime?.evictUser(target.userId);

    return { status: 'suspended' };
  }

  /**
   * Restores a suspended member.
   *
   * Only meaningful for a membership that still holds roles: a removed member or
   * a refused applicant has none, and quietly reactivating them would hand back a
   * signed-in-but-powerless account without anybody deciding to. Those cases
   * answer `409 ILLEGAL_TRANSITION`, and the person is invited again.
   */
  async reactivate(
    sessionId: string | null,
    organizationId: string,
    membershipId: string,
  ): Promise<MembershipActionResponse> {
    const session = await requireSession(this.sessions, sessionId);
    const actor = await this.requireManage(session.userId, organizationId);

    const target = await withTenant(this.db, organizationId, (tx) =>
      this.findTarget(tx, organizationId, membershipId),
    );
    if (target.status !== 'suspended') {
      throw new AppError('ILLEGAL_TRANSITION', 409, 'هذه العضوية ليست موقوفة.');
    }

    // Rule R1: while suspended they may have joined somewhere else, and restoring
    // this row would leave two live memberships.
    const live = await withUser(this.db, target.userId, (tx) =>
      tx
        .select({ tenantId: organizationMembers.tenantId, status: organizationMembers.status })
        .from(organizationMembers)
        .where(eq(organizationMembers.userId, target.userId)),
    );
    if (live.some((row) => row.tenantId !== organizationId && row.status !== 'suspended')) {
      throw new AppError(
        'SINGLE_MEMBERSHIP',
        409,
        'انضم هذا الشخص إلى مؤسسة أخرى، فلا يمكن إعادة تفعيل عضويته هنا.',
      );
    }

    const now = this.now();
    await withTenant(this.db, organizationId, async (tx) => {
      const held = await tx
        .select({ roleId: memberRoles.roleId })
        .from(memberRoles)
        .where(
          and(eq(memberRoles.tenantId, organizationId), eq(memberRoles.memberId, membershipId)),
        );

      if (held.length === 0) {
        throw new AppError('ILLEGAL_TRANSITION', 409, 'انتهت هذه العضوية. أرسل دعوة جديدة.');
      }

      /**
       * Reactivation restores grants, so it is an appointment.
       *
       * Suspension keeps the roles on purpose; the consequence is that flipping a
       * membership back to `active` hands them to someone again. Without this
       * check a member delegated only `member.manage` could reactivate a suspended
       * administrator and acquire tenant-wide authority — the exact move `approve`,
       * invitation creation and role replacement already refuse. Every retained
       * role is checked, because every one of them is being granted again.
       */
      for (const role of held) {
        await this.assertAppointmentAllowed(tx, organizationId, role.roleId, actor.permissions);
      }

      await tx
        .update(organizationMembers)
        .set({ status: 'active', joinedAt: now, updatedAt: now })
        .where(
          and(
            eq(organizationMembers.tenantId, organizationId),
            eq(organizationMembers.id, membershipId),
          ),
        );
    });

    return { status: 'active' };
  }

  /** Loads the caller's membership row *and* its effective permissions. */
  private async loadContext(userId: string, tenantId: string): Promise<TenantContext> {
    return withTenant(this.db, tenantId, async (tx) => {
      const [member] = await tx
        .select({ id: organizationMembers.id, status: organizationMembers.status })
        .from(organizationMembers)
        .where(
          and(eq(organizationMembers.tenantId, tenantId), eq(organizationMembers.userId, userId)),
        )
        .limit(1);

      // A stranger learns nothing: no code distinguishes "wrong tenant" from
      // "not a member", which is the rule the resource checks follow too (Q23).
      if (!member) throw new AppError('NOT_FOUND', 404, 'العضوية غير موجودة.');

      /**
       * A deleted tenant is closed, not missing (P10-T3).
       *
       * Checked after membership so a stranger still gets the 404 that reveals
       * nothing, but before the status checks: a pending member of a deleted
       * organization should hear that the workspace is gone, not that their request
       * is still under review. This single check is why deletion ends access to
       * every tenant route at once rather than route by route.
       */
      const [organization] = await tx
        .select({ deletedAt: organizations.deletedAt })
        .from(organizations)
        .where(eq(organizations.id, tenantId))
        .limit(1);

      if (organization === undefined) throw new AppError('NOT_FOUND', 404, 'العضوية غير موجودة.');
      if (organization.deletedAt !== null) {
        throw new AppError(
          'ORGANIZATION_DELETED',
          410,
          'هذه المؤسسة محذوفة ولا يمكن الوصول إليها. سيُحذف محتواها نهائيًا بعد انتهاء مهلة السماح.',
        );
      }

      if (member.status === 'pending') {
        throw new AppError('MEMBERSHIP_PENDING', 403, 'طلب انضمامك ما زال قيد المراجعة.');
      }
      if (member.status !== 'active') {
        throw new AppError('MEMBERSHIP_REJECTED', 403, 'عضويتك في هذه المؤسسة غير فعّالة.');
      }

      const grants = await tx
        .select({
          roleId: roles.id,
          roleKey: roles.systemKey,
          disabled: roles.isDisabled,
          permission: rolePermissions.permissionKey,
          effect: rolePermissions.effect,
        })
        .from(memberRoles)
        .innerJoin(
          roles,
          and(eq(roles.id, memberRoles.roleId), eq(roles.tenantId, memberRoles.tenantId)),
        )
        .leftJoin(
          rolePermissions,
          and(eq(rolePermissions.roleId, roles.id), eq(rolePermissions.tenantId, roles.tenantId)),
        )
        .where(and(eq(memberRoles.tenantId, tenantId), eq(memberRoles.memberId, member.id)));

      const byRole = new Map<
        string,
        { roleKey: string; disabled: boolean; grants: PermissionGrant[] }
      >();
      for (const row of grants) {
        const entry = byRole.get(row.roleId) ?? {
          roleKey: row.roleKey ?? row.roleId,
          disabled: row.disabled ?? false,
          grants: [],
        };
        if (row.permission !== null) {
          entry.grants.push({
            permission: row.permission as PermissionKey,
            effect: (row.effect === 'deny' ? 'deny' : 'allow') as PermissionEffect,
          });
        }
        byRole.set(row.roleId, entry);
      }

      return {
        userId,
        tenantId,
        membershipId: member.id,
        permissions: evaluatePermissions([...byRole.values()] as RoleGrants[]),
      };
    });
  }

  /** Loads the caller's context and refuses unless they hold `member.manage`. */
  private async requireManage(userId: string, tenantId: string): Promise<TenantContext> {
    const context = await this.loadContext(userId, tenantId);
    if (!context.permissions.has('member.manage')) {
      throw new AppError('FORBIDDEN', 403, 'تحتاج صلاحية إدارة الأعضاء لهذا الإجراء.');
    }
    return context;
  }

  /** The tenant of the caller's active membership, or a reason there is none. */
  private async resolveTenant(userId: string): Promise<string> {
    const rows = await withUser(this.db, userId, (tx) =>
      tx
        .select({ tenantId: organizationMembers.tenantId, status: organizationMembers.status })
        .from(organizationMembers)
        .where(eq(organizationMembers.userId, userId)),
    );

    // A deleted tenant is not somewhere a session can act (P10-T3). The directory
    // row is the public marker that deletion removes, and it is readable without a
    // tenant context — which is the whole point here: there is no tenant to filter
    // by yet.
    const liveTenantIds = await this.liveTenantIds(rows.map((row) => row.tenantId));

    const active = rows.find((row) => row.status === 'active' && liveTenantIds.has(row.tenantId));
    if (active) return active.tenantId;

    if (rows.some((row) => row.status === 'pending' && liveTenantIds.has(row.tenantId))) {
      throw new AppError('MEMBERSHIP_PENDING', 403, 'طلب انضمامك ما زال قيد المراجعة.');
    }

    throw new AppError('NOT_FOUND', 404, 'لست عضوًا في أي مؤسسة بعد.');
  }

  /**
   * Which of these tenants still exist, by their public directory rows.
   *
   * The lookup a tenant resolver and `me()` both need, and it goes through the
   * directory rather than `organizations` for a reason that is structural: a
   * membership is discovered *before* a tenant context exists, so a
   * RLS-protected read would return nothing — including the row that says which
   * tenant to read. Deletion removes the directory row in its own transaction, so
   * the marker cannot be stale in the direction that matters (a live tenant with no
   * entry is impossible; a dead one with an entry is one commit away).
   */
  private async liveTenantIds(tenantIds: readonly string[]): Promise<Set<string>> {
    if (tenantIds.length === 0) return new Set();

    const rows = await this.db
      .select({ id: organizationDirectory.organizationId })
      .from(organizationDirectory)
      .where(inArray(organizationDirectory.organizationId, [...new Set(tenantIds)]));

    return new Set(rows.map((row) => row.id));
  }

  /** One membership of this tenant, or a 404 that reveals nothing else. */
  private async findTarget(
    tx: Transaction,
    tenantId: string,
    membershipId: string,
  ): Promise<{ id: string; userId: string; status: string }> {
    const [target] = await tx
      .select({
        id: organizationMembers.id,
        userId: organizationMembers.userId,
        status: organizationMembers.status,
      })
      .from(organizationMembers)
      .where(
        and(eq(organizationMembers.tenantId, tenantId), eq(organizationMembers.id, membershipId)),
      )
      .limit(1);

    if (!target) throw new AppError('NOT_FOUND', 404, 'العضوية غير موجودة.');
    return target;
  }

  /** The requested role, or the tenant's `resident` role, validated for the tenant. */
  private async resolveRoleId(
    tx: Transaction,
    tenantId: string,
    requested?: string,
  ): Promise<string> {
    if (requested !== undefined) {
      const [role] = await tx
        .select({ id: roles.id })
        .from(roles)
        .where(
          and(eq(roles.tenantId, tenantId), eq(roles.id, requested), eq(roles.isDisabled, false)),
        )
        .limit(1);
      if (!role) throw new AppError('NOT_FOUND', 404, 'الدور غير موجود أو معطّل.');
      return role.id;
    }

    const [resident] = await tx
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.tenantId, tenantId), eq(roles.systemKey, 'resident')))
      .limit(1);

    if (!resident) {
      // Every tenant is created with the six system roles; a missing one means the
      // database is not in a state the product can operate on.
      throw new AppError('INTERNAL_ERROR', 500, 'دور «مقيم» غير مهيأ لهذه المؤسسة.');
    }
    return resident.id;
  }

  /**
   * Appointment is a grant (edgeCases Q21): every permission the chosen role
   * grants must already be held by the actor, or a delegated roster manager
   * could approve a second account into `org_admin`.
   */
  private async assertAppointmentAllowed(
    tx: Transaction,
    tenantId: string,
    roleId: string,
    held: ReadonlySet<PermissionKey>,
  ): Promise<void> {
    const rows = await tx
      .select({ permission: rolePermissions.permissionKey })
      .from(rolePermissions)
      .where(
        and(
          eq(rolePermissions.tenantId, tenantId),
          eq(rolePermissions.roleId, roleId),
          eq(rolePermissions.effect, 'allow'),
        ),
      );

    const missing = rows
      .map((row) => row.permission)
      .filter((permission, index, all) => all.indexOf(permission) === index)
      .filter((permission) => !held.has(permission as PermissionKey));
    if (missing.length === 0) return;

    throw new AppError(
      'PERMISSION_NOT_HELD',
      403,
      'لا يمكنك تعيين دور يمنح صلاحية لا تملكها أنت.',
      missing.map((permission) => ({ path: 'roleId', message: permission })),
    );
  }

  /**
   * Refuses when this membership is the only active holder of `org_admin`.
   *
   * Shared by removal, suspension, and role replacement: all three can leave a
   * workspace with nobody able to administer it, and the answer is the same
   * (edgeCases Q14). The count includes the target, so the check is
   * "this is the last one", not "there is exactly one other".
   *
   * **The count and the write are serialised per tenant.** Reading the holder
   * set and then writing is check-then-act: two admins demoting themselves at the
   * same moment each read "2 holders" and both commit, ending with zero. The
   * transaction-scoped advisory lock costs one round-trip on an operation a
   * human performs rarely, and it is the same mechanism the category tree and
   * the organization slug already use for their own invariants.
   */
  private async assertNotLastAdmin(
    tx: Transaction,
    tenantId: string,
    memberId: string,
  ): Promise<void> {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`fixflow.org_admins:${tenantId}`}))`,
    );

    const admins = await tx
      .select({ memberId: memberRoles.memberId })
      .from(memberRoles)
      .innerJoin(
        roles,
        and(eq(roles.id, memberRoles.roleId), eq(roles.tenantId, memberRoles.tenantId)),
      )
      .innerJoin(
        organizationMembers,
        and(
          eq(organizationMembers.id, memberRoles.memberId),
          eq(organizationMembers.tenantId, memberRoles.tenantId),
        ),
      )
      .where(
        and(
          eq(memberRoles.tenantId, tenantId),
          eq(roles.systemKey, 'org_admin'),
          eq(roles.isDisabled, false),
          eq(organizationMembers.status, 'active'),
        ),
      );

    const holders = new Set(admins.map((row) => row.memberId));
    if (holders.has(memberId) && holders.size <= 1) {
      throw new AppError('LAST_ADMIN', 409, 'لا يمكن ترك المؤسسة بلا مدير. عيّن مديرًا آخر أولًا.');
    }
  }

  /** Whether this membership holds an enabled `org_admin` role. */
  private async holdsAdminRole(
    tx: Transaction,
    tenantId: string,
    memberId: string,
  ): Promise<boolean> {
    const [row] = await tx
      .select({ roleId: roles.id })
      .from(memberRoles)
      .innerJoin(
        roles,
        and(eq(roles.id, memberRoles.roleId), eq(roles.tenantId, memberRoles.tenantId)),
      )
      .where(
        and(
          eq(memberRoles.tenantId, tenantId),
          eq(memberRoles.memberId, memberId),
          eq(roles.systemKey, 'org_admin'),
          eq(roles.isDisabled, false),
        ),
      )
      .limit(1);

    return row !== undefined;
  }
}
