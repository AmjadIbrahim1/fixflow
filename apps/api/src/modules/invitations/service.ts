import { createHash, randomBytes } from 'node:crypto';

import {
  invitations,
  memberRoles,
  organizationDirectory,
  organizationMembers,
  rolePermissions,
  roles,
  users,
  withInvitationToken,
  withTenant,
  withUser,
  type Database,
  type Transaction,
} from '@fixflow/db';
import { AppError, type Locale } from '@fixflow/shared';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';

import { isUniqueViolation } from '../../lib/pg-errors.js';
import { assertPasswordStrength, hashPassword } from '../auth/password.js';

import type { EmailQueue } from '../../lib/email-queue.js';
import type { MembershipService, TenantContext } from '../memberships/service.js';
import type {
  AcceptInvitationRequest,
  AcceptInvitationResponse,
  CreateInvitationRequest,
  InvitationListResponse,
  InvitationPreviewRequest,
  InvitationPreviewResponse,
  InvitationResponse,
} from '@fixflow/contracts';

/**
 * Invitations: the tenant's offer of membership, and the public path that
 * accepts one (P10-T2).
 *
 * Four rules, and each one is a decision rather than an implementation detail:
 *
 *  1. **Seven days, one live link** (edgeCases Q12). A resend *revokes* the old
 *     row and inserts a new one, so the history of "a link was sent and then
 *     invalidated" survives and the old token answers `410 TOKEN_USED` instead of
 *     looking like a typo.
 *  2. **An address belongs to one organization** (edgeCases Q13 + R1). Inviting
 *     somebody who already has a live membership elsewhere is refused at
 *     invitation time, and again at acceptance time — the world can change
 *     between an email and its click.
 *  3. **The link proves the address.** Accepting for a brand-new email creates a
 *     user marked verified: asking for a second verification email would be
 *     asking them to prove the same thing twice.
 *  4. **Nothing here is cached.** Every call reloads the caller's permissions
 *     through `MembershipService`, so a role edit lands on the next click
 *     (edgeCases Q20).
 */

/** Invitation lifetime (edgeCases Q12). */
const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** The columns the roster and the accept path read. */
type StoredInvitation = {
  id: string;
  tenantId: string;
  email: string;
  roleId: string;
  expiresAt: Date;
  acceptedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
};

export interface InvitationServiceOptions {
  db: Database;
  /** Used for the caller's authority, never for its own storage. */
  members: MembershipService;
  emailQueue: EmailQueue;
  /** Where the links point, e.g. `https://app.fixflow.test`. */
  webBaseUrl: string;
  now?: () => Date;
}

/** A freshly minted token: never stored, only emailed. */
function newInvitationToken(): string {
  return randomBytes(32).toString('base64url');
}

/** SHA-256 hex. The database never sees the raw value. */
function hashInvitationToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

export class InvitationService {
  private readonly db: Database;
  private readonly members: MembershipService;
  private readonly emailQueue: EmailQueue;
  private readonly webBaseUrl: string;
  private readonly now: () => Date;

  constructor(options: InvitationServiceOptions) {
    this.db = options.db;
    this.members = options.members;
    this.emailQueue = options.emailQueue;
    this.webBaseUrl = options.webBaseUrl.replace(/\/+$/, '');
    this.now = options.now ?? (() => new Date());
  }

  /** Every live invitation for the tenant. */
  async list(sessionId: string | null, tenantId: string): Promise<InvitationListResponse> {
    await this.requireManage(sessionId, tenantId);

    const rows = await withTenant(this.db, tenantId, (tx) =>
      tx
        .select({
          id: invitations.id,
          email: invitations.email,
          expiresAt: invitations.expiresAt,
          createdAt: invitations.createdAt,
          roleId: roles.id,
          roleName: roles.name,
          roleSystemKey: roles.systemKey,
        })
        .from(invitations)
        .innerJoin(
          roles,
          and(eq(roles.id, invitations.roleId), eq(roles.tenantId, invitations.tenantId)),
        )
        .where(
          and(
            eq(invitations.tenantId, tenantId),
            isNull(invitations.acceptedAt),
            isNull(invitations.revokedAt),
          ),
        )
        .orderBy(desc(invitations.createdAt)),
    );

    return {
      data: rows.map((row) => ({
        id: row.id,
        email: row.email,
        role: { id: row.roleId, name: row.roleName, systemKey: row.roleSystemKey },
        expiresAt: row.expiresAt.toISOString(),
        createdAt: row.createdAt.toISOString(),
      })),
    };
  }

  /** Invites an address, replacing any live invitation for it. */
  async create(
    sessionId: string | null,
    tenantId: string,
    input: CreateInvitationRequest,
  ): Promise<InvitationResponse> {
    const actor = await this.requireManage(sessionId, tenantId);
    // Normalised here as well as in the contract: the service is a layer a job or
    // a future route can call, and the database's lowercase CHECK is the last line
    // of defence, not the first.
    const email = input.email.trim().toLowerCase();
    const now = this.now();

    await this.assertAddressIsFree(email, tenantId);
    const organization = await this.loadOrganization(tenantId);

    const created = await withTenant(this.db, tenantId, async (tx) => {
      const role = await this.resolveRole(tx, tenantId, input.roleId);
      await this.assertAppointmentAllowed(tx, tenantId, role.id, actor.permissions);
      const row = await this.insertInvitation(tx, {
        tenantId,
        email,
        roleId: role.id,
        invitedBy: actor.userId,
        now,
      });

      return { row, role };
    });

    await this.sendInvitation({
      tenantId,
      email,
      rawToken: created.row.rawToken,
      invitationId: created.row.invitation.id,
      organizationName: organization.name,
      now,
    });

    return { invitation: this.summaryOf(created.row.invitation, created.role) };
  }

  /**
   * Re-issues an invitation.
   *
   * The old row is revoked, not overwritten: "the link in the first email no
   * longer works" is a fact the product should be able to state, and the new row
   * is where the seven-day clock restarts.
   */
  async resend(
    sessionId: string | null,
    tenantId: string,
    invitationId: string,
  ): Promise<InvitationResponse> {
    const actor = await this.requireManage(sessionId, tenantId);
    const now = this.now();

    const replaced = await withTenant(this.db, tenantId, async (tx) => {
      const original = await this.findLiveById(tx, tenantId, invitationId);
      if (original === undefined) {
        throw new AppError('NOT_FOUND', 404, 'الدعوة غير موجودة أو لم تعد سارية.');
      }

      await tx
        .update(invitations)
        .set({ revokedAt: now })
        .where(and(eq(invitations.tenantId, tenantId), eq(invitations.id, invitationId)));

      const role = await this.findRoleById(tx, tenantId, original.roleId);
      await this.assertAppointmentAllowed(tx, tenantId, role.id, actor.permissions);
      const row = await this.insertInvitation(tx, {
        tenantId,
        email: original.email,
        roleId: original.roleId,
        invitedBy: actor.userId,
        now,
      });

      return { row, role, email: original.email };
    });

    const organization = await this.loadOrganization(tenantId);
    await this.sendInvitation({
      tenantId,
      email: replaced.email,
      rawToken: replaced.row.rawToken,
      invitationId: replaced.row.invitation.id,
      organizationName: organization.name,
      now,
    });

    return { invitation: this.summaryOf(replaced.row.invitation, replaced.role) };
  }

  /** Withdraws an invitation. The row stays as the record that it existed. */
  async revoke(sessionId: string | null, tenantId: string, invitationId: string): Promise<void> {
    await this.requireManage(sessionId, tenantId);

    const revoked = await withTenant(this.db, tenantId, (tx) =>
      tx
        .update(invitations)
        .set({ revokedAt: this.now() })
        .where(
          and(
            eq(invitations.tenantId, tenantId),
            eq(invitations.id, invitationId),
            isNull(invitations.acceptedAt),
            isNull(invitations.revokedAt),
          ),
        )
        .returning({ id: invitations.id }),
    );

    if (revoked.length === 0) {
      throw new AppError('NOT_FOUND', 404, 'الدعوة غير موجودة أو لم تعد سارية.');
    }
  }

  /**
   * What a person holding a link may see before they have a session.
   *
   * The token is the authority, so this answers exactly three things: which
   * organization invited this address, whether an account already exists (which
   * decides "sign in" versus "choose a password"), and when the link dies. No
   * member list, no counts, no settings (edgeCases Q9).
   */
  async preview(input: InvitationPreviewRequest): Promise<InvitationPreviewResponse> {
    const row = await this.findByToken(input.token);
    this.assertUsable(row, this.now());

    const organization = await this.loadOrganization(row.tenantId);
    const existing = await this.findUserByEmail(row.email);

    return {
      organization,
      email: row.email,
      hasAccount: existing !== undefined,
      expiresAt: row.expiresAt.toISOString(),
    };
  }

  /**
   * Accepts an invitation.
   *
   * Two paths, one link:
   *
   *  - **an existing account** is linked to the tenant and keeps its own
   *    password; the invitation proves the address, not a new credential;
   *  - **a new address** creates a verified user, because possession of the
   *    emailed link is the same proof `verify-email` would collect.
   *
   * Both end with one `active` membership carrying the invited role, and the
   * invitation row marked accepted — which is what makes the link single use.
   */
  async accept(input: AcceptInvitationRequest): Promise<AcceptInvitationResponse> {
    const now = this.now();
    const row = await this.findByToken(input.token);
    this.assertUsable(row, now);

    const organization = await this.loadOrganization(row.tenantId);
    const existing = await this.findUserByEmail(row.email);

    // Rule R1 again, checked at the moment it matters: the address may have
    // joined another organization since the invitation was written.
    if (existing !== undefined) {
      const memberships = await withUser(this.db, existing.id, (tx) =>
        tx
          .select({ tenantId: organizationMembers.tenantId, status: organizationMembers.status })
          .from(organizationMembers)
          .where(eq(organizationMembers.userId, existing.id)),
      );
      if (
        memberships.some(
          (member) => member.tenantId !== row.tenantId && member.status !== 'suspended',
        )
      ) {
        throw new AppError(
          'SINGLE_MEMBERSHIP',
          409,
          'هذا البريد مرتبط بمؤسسة أخرى. لا يمكن قبول الدعوة الآن.',
        );
      }
    }

    const accepted = await withTenant(this.db, row.tenantId, async (tx) => {
      const invitation = await this.findLiveById(tx, row.tenantId, row.id);
      // Re-read inside the tenant transaction: two clicks on the same link race,
      // and the second one must lose.
      if (invitation === undefined) {
        throw new AppError('TOKEN_USED', 410, 'تم استخدام هذه الدعوة بالفعل.');
      }
      this.assertUsable(invitation, now);

      const roleId = await this.resolveAcceptRole(tx, row.tenantId, row.roleId);
      const userId = existing?.id ?? (await this.createAccount(tx, row.email, input, now));

      const [membership] = await tx
        .insert(organizationMembers)
        .values({
          tenantId: row.tenantId,
          userId,
          status: 'active',
          joinedAt: now,
          createdAt: now,
          updatedAt: now,
        })
        // A previously refused or removed person already has a row; accepting an
        // invitation is a decision to restore it, not a conflict.
        .onConflictDoUpdate({
          target: [organizationMembers.tenantId, organizationMembers.userId],
          set: { status: 'active', joinedAt: now, updatedAt: now },
        })
        .returning({ id: organizationMembers.id });

      if (membership === undefined) throw new Error('accept: membership upsert returned no row');

      /**
       * A suspension preserves grants by design (see `MembershipService.suspend`),
       * so a returning member arrives carrying roles nobody re-approved. Accepting
       * an invitation only ever *added* the invited role (`onConflictDoNothing`),
       * which left the stale set in place and made the appointment check — run for
       * the invited role alone — beside the point.
       *
       * The grants are now set to exactly what the invitation carries: accepting
       * is a fresh decision about this person, and it must not also be an implicit
       * re-appointment to whatever they held before the suspension.
       */
      await tx
        .delete(memberRoles)
        .where(
          and(eq(memberRoles.tenantId, row.tenantId), eq(memberRoles.memberId, membership.id)),
        );
      await tx
        .insert(memberRoles)
        .values({ tenantId: row.tenantId, memberId: membership.id, roleId });

      // Guarded so a concurrent accept cannot mark the same row twice: the
      // `WHERE` is the compare-and-set, and an empty result is the race loser.
      const claimed = await tx
        .update(invitations)
        .set({ acceptedAt: now })
        .where(
          and(
            eq(invitations.tenantId, row.tenantId),
            eq(invitations.id, row.id),
            isNull(invitations.acceptedAt),
            isNull(invitations.revokedAt),
          ),
        )
        .returning({ id: invitations.id });

      if (claimed.length === 0) {
        throw new AppError('TOKEN_USED', 410, 'تم استخدام هذه الدعوة بالفعل.');
      }

      return { hasAccount: existing !== undefined };
    });

    return { organization, hasAccount: accepted.hasAccount };
  }

  /** The caller's authority in the tenant, or `403`. */
  private async requireManage(sessionId: string | null, tenantId: string): Promise<TenantContext> {
    const context = await this.members.resolveTenantContext(sessionId, tenantId);
    if (!context.permissions.has('member.manage')) {
      throw new AppError('FORBIDDEN', 403, 'تحتاج صلاحية إدارة الأعضاء لهذا الإجراء.');
    }
    return context;
  }

  /**
   * Appointment is a grant (edgeCases Q21): the actor must hold every
   * permission the chosen role would grant, otherwise a delegated roster
   * manager could invite or re-send an invitation for `org_admin`.
   */
  private async assertAppointmentAllowed(
    tx: Transaction,
    tenantId: string,
    roleId: string,
    held: ReadonlySet<string>,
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
      .filter((permission) => !held.has(permission));
    if (missing.length === 0) return;

    throw new AppError(
      'PERMISSION_NOT_HELD',
      403,
      'لا يمكنك تعيين دور يمنح صلاحية لا تملكها أنت.',
      missing.map((permission) => ({ path: 'roleId', message: permission })),
    );
  }

  /**
   * The row behind a raw token, read through the token-scoped policy.
   *
   * This is the only query in the product that touches a tenant table without a
   * tenant: the tenant is what the lookup is discovering. The policy narrows it
   * to an exact hash match and to `SELECT` (see `withInvitationToken`).
   */
  private async findByToken(rawToken: string): Promise<StoredInvitation> {
    const tokenHash = hashInvitationToken(rawToken);

    const row = await withInvitationToken(this.db, tokenHash, async (tx) => {
      const [found] = await tx
        .select({
          id: invitations.id,
          tenantId: invitations.tenantId,
          email: invitations.email,
          roleId: invitations.roleId,
          expiresAt: invitations.expiresAt,
          acceptedAt: invitations.acceptedAt,
          revokedAt: invitations.revokedAt,
          createdAt: invitations.createdAt,
        })
        .from(invitations)
        .where(eq(invitations.tokenHash, tokenHash))
        .limit(1);
      return found;
    });

    if (row === undefined) {
      throw new AppError('TOKEN_INVALID', 400, 'رابط الدعوة غير صالح.');
    }
    return row;
  }

  /** One still-open invitation of this tenant, or `undefined`. */
  private async findLiveById(
    tx: Transaction,
    tenantId: string,
    invitationId: string,
  ): Promise<StoredInvitation | undefined> {
    const [row] = await tx
      .select({
        id: invitations.id,
        tenantId: invitations.tenantId,
        email: invitations.email,
        roleId: invitations.roleId,
        expiresAt: invitations.expiresAt,
        acceptedAt: invitations.acceptedAt,
        revokedAt: invitations.revokedAt,
        createdAt: invitations.createdAt,
      })
      .from(invitations)
      .where(
        and(
          eq(invitations.tenantId, tenantId),
          eq(invitations.id, invitationId),
          isNull(invitations.acceptedAt),
          isNull(invitations.revokedAt),
        ),
      )
      .limit(1);
    return row;
  }

  /** Refuses a settled or expired link, in that order. */
  private assertUsable(row: StoredInvitation, now: Date): void {
    if (row.revokedAt !== null) {
      throw new AppError('TOKEN_USED', 410, 'أُبطلت هذه الدعوة. اطلب دعوة جديدة.');
    }
    if (row.acceptedAt !== null) {
      throw new AppError('TOKEN_USED', 410, 'تم استخدام هذه الدعوة بالفعل.');
    }
    if (row.expiresAt.getTime() <= now.getTime()) {
      throw new AppError('TOKEN_EXPIRED', 410, 'انتهت صلاحية هذه الدعوة. اطلب دعوة جديدة.');
    }
  }

  /** Inserts a live invitation and hands back the raw token for the mail. */
  private async insertInvitation(
    tx: Transaction,
    values: {
      tenantId: string;
      email: string;
      roleId: string;
      invitedBy: string;
      now: Date;
    },
  ): Promise<{ rawToken: string; invitation: StoredInvitation }> {
    // Any live invitation for the address is withdrawn first: the partial unique
    // index allows one at a time, and "resend" is the same offer, not a second.
    await tx
      .update(invitations)
      .set({ revokedAt: values.now })
      .where(
        and(
          eq(invitations.tenantId, values.tenantId),
          eq(invitations.email, values.email),
          isNull(invitations.acceptedAt),
          isNull(invitations.revokedAt),
        ),
      );

    const rawToken = newInvitationToken();
    const [row] = await tx
      .insert(invitations)
      .values({
        tenantId: values.tenantId,
        email: values.email,
        roleId: values.roleId,
        tokenHash: hashInvitationToken(rawToken),
        invitedBy: values.invitedBy,
        expiresAt: new Date(values.now.getTime() + INVITATION_TTL_MS),
        createdAt: values.now,
      })
      .returning({
        id: invitations.id,
        tenantId: invitations.tenantId,
        email: invitations.email,
        roleId: invitations.roleId,
        expiresAt: invitations.expiresAt,
        acceptedAt: invitations.acceptedAt,
        revokedAt: invitations.revokedAt,
        createdAt: invitations.createdAt,
      });

    if (row === undefined) throw new Error('insertInvitation: insert returned no row');
    return { rawToken, invitation: row };
  }

  /** The requested role, or the tenant's `resident` role, validated for the tenant. */
  private async resolveRole(
    tx: Transaction,
    tenantId: string,
    requested?: string,
  ): Promise<{ id: string; name: string; systemKey: string | null }> {
    if (requested !== undefined) return this.findRoleById(tx, tenantId, requested);

    const [resident] = await tx
      .select({ id: roles.id, name: roles.name, systemKey: roles.systemKey })
      .from(roles)
      .where(
        and(
          eq(roles.tenantId, tenantId),
          eq(roles.systemKey, 'resident'),
          eq(roles.isDisabled, false),
        ),
      )
      .limit(1);

    if (resident === undefined) {
      throw new AppError('INTERNAL_ERROR', 500, 'دور «مقيم» غير مهيأ لهذه المؤسسة.');
    }
    return resident;
  }

  /** A role the tenant owns and can still use. A foreign id is a 404. */
  private async findRoleById(
    tx: Transaction,
    tenantId: string,
    roleId: string,
  ): Promise<{ id: string; name: string; systemKey: string | null }> {
    const [role] = await tx
      .select({ id: roles.id, name: roles.name, systemKey: roles.systemKey })
      .from(roles)
      .where(and(eq(roles.tenantId, tenantId), eq(roles.id, roleId)))
      .limit(1);

    if (role === undefined) {
      throw new AppError('NOT_FOUND', 404, 'الدور غير موجود في هذه المؤسسة.');
    }
    return role;
  }

  /**
   * The role the invitee actually gets.
   *
   * A role disabled between the invitation and the click falls back to `resident`
   * rather than failing: the operator's intent was membership, and refusing the
   * acceptance because an administrator changed the matrix an hour earlier would
   * strand the person with a broken link and no explanation.
   */
  private async resolveAcceptRole(
    tx: Transaction,
    tenantId: string,
    invitedRoleId: string,
  ): Promise<string> {
    const [invited] = await tx
      .select({ id: roles.id })
      .from(roles)
      .where(
        and(eq(roles.tenantId, tenantId), eq(roles.id, invitedRoleId), eq(roles.isDisabled, false)),
      )
      .limit(1);

    if (invited !== undefined) return invited.id;
    return (await this.resolveRole(tx, tenantId)).id;
  }

  /** The response shape both `create` and `resend` answer with. */
  private summaryOf(
    invitation: StoredInvitation,
    role: { id: string; name: string; systemKey: string | null },
  ) {
    return {
      id: invitation.id,
      email: invitation.email,
      role: { id: role.id, name: role.name, systemKey: role.systemKey },
      expiresAt: invitation.expiresAt.toISOString(),
      createdAt: invitation.createdAt.toISOString(),
    };
  }

  /** Queues the invitation mail. The worker renders it; the API never sends. */
  private async sendInvitation(args: {
    tenantId: string;
    email: string;
    rawToken: string;
    invitationId: string;
    organizationName: string;
    now: Date;
  }): Promise<void> {
    const person = await this.findUserByEmail(args.email);

    await this.emailQueue.enqueue({
      tenantId: args.tenantId,
      to: args.email,
      template: 'invitation',
      // An existing account gets the mail in its own language; a stranger gets
      // the product default (Arabic, Q40).
      locale: (person?.locale ?? 'ar') as Locale,
      entityId: args.invitationId,
      version: args.now.getTime(),
      data: {
        actionUrl: `${this.webBaseUrl}/accept-invitation?token=${encodeURIComponent(args.rawToken)}`,
        detail: args.organizationName,
      },
    });
  }

  /** The three public fields, read from the directory rather than `organizations`. */
  private async loadOrganization(
    tenantId: string,
  ): Promise<{ id: string; name: string; slug: string }> {
    const [organization] = await this.db
      .select({
        id: organizationDirectory.organizationId,
        name: organizationDirectory.name,
        slug: organizationDirectory.slug,
      })
      .from(organizationDirectory)
      .where(eq(organizationDirectory.organizationId, tenantId))
      .limit(1);

    if (organization === undefined) {
      throw new AppError('NOT_FOUND', 404, 'المؤسسة غير موجودة.');
    }
    return organization;
  }

  /** Case-insensitive by `lower(email)`, matching the unique index on `users`. */
  private async findUserByEmail(
    email: string,
  ): Promise<{ id: string; locale: string } | undefined> {
    const [user] = await this.db
      .select({ id: users.id, locale: users.locale })
      .from(users)
      .where(sql`lower(${users.email}) = ${email}`)
      .limit(1);
    return user;
  }

  /**
   * Rule R1 at invitation time (edgeCases Q13).
   *
   * A suspended membership does not count, so somebody who left an organization
   * can be invited back; an `active` or `pending` one does, and the address
   * cannot belong to two tenants at once.
   */
  private async assertAddressIsFree(email: string, tenantId: string): Promise<void> {
    const existing = await this.findUserByEmail(email);
    if (existing === undefined) return;

    const memberships = await withUser(this.db, existing.id, (tx) =>
      tx
        .select({ tenantId: organizationMembers.tenantId, status: organizationMembers.status })
        .from(organizationMembers)
        .where(eq(organizationMembers.userId, existing.id)),
    );

    if (memberships.some((row) => row.tenantId === tenantId && row.status !== 'suspended')) {
      throw new AppError('EMAIL_TAKEN', 409, 'هذا البريد عضو في المؤسسة بالفعل.', [
        { path: 'email', message: 'already a member of this organization' },
      ]);
    }

    if (memberships.some((row) => row.tenantId !== tenantId && row.status !== 'suspended')) {
      throw new AppError(
        'SINGLE_MEMBERSHIP',
        409,
        'هذا البريد مرتبط بمؤسسة أخرى. لا يمكن دعوته إلى مؤسسة ثانية.',
        [{ path: 'email', message: 'the address already belongs to another organization' }],
      );
    }
  }

  /**
   * Creates the account an invitation was sent to.
   *
   * `email_verified_at` is set to now: the person clicked a link that reached
   * that inbox, which is exactly the proof a verification mail collects. Asking
   * for it twice would teach people that the second mail is the real one.
   */
  private async createAccount(
    tx: Transaction,
    email: string,
    input: AcceptInvitationRequest,
    now: Date,
  ): Promise<string> {
    const name = input.name?.trim();
    const password = input.password;
    if (password === undefined) {
      throw new AppError('VALIDATION_ERROR', 400, 'أدخل الاسم وكلمة المرور لإنشاء الحساب.', [
        ...(name === undefined || name === ''
          ? [{ path: 'name', message: 'required to create an account' }]
          : []),
        { path: 'password', message: 'required to create an account' },
      ]);
    }
    if (name === undefined || name === '') {
      throw new AppError('VALIDATION_ERROR', 400, 'أدخل الاسم وكلمة المرور لإنشاء الحساب.', [
        { path: 'name', message: 'required to create an account' },
      ]);
    }

    assertPasswordStrength(password, email);
    const passwordHash = await hashPassword(password);

    try {
      const [user] = await tx
        .insert(users)
        .values({
          email,
          passwordHash,
          name: name ?? email,
          // The product default; the person can change it in settings later.
          locale: 'ar',
          emailVerifiedAt: now,
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: users.id });

      if (user === undefined) throw new Error('createAccount: insert returned no row');
      return user.id;
    } catch (error) {
      if (isUniqueViolation(error)) {
        // A second registration for the same address landed between the lookup
        // and the insert; the answer is the one the registration endpoint gives.
        throw new AppError('EMAIL_TAKEN', 409, 'هذا البريد مسجّل بالفعل.');
      }
      throw error;
    }
  }
}
