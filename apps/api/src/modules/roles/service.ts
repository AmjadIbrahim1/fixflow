import {
  memberRoles,
  organizationMembers,
  rolePermissions,
  roles,
  withTenant,
  type Database,
  type Transaction,
} from '@fixflow/db';
import { AppError, PERMISSIONS } from '@fixflow/shared';
import { and, desc, eq, sql } from 'drizzle-orm';

import { isUniqueViolation } from '../../lib/pg-errors.js';

import type { TenantScope } from '../../lib/tenant-scope.js';
import type { RealtimeEmitter } from '../../realtime/emitter.js';
import type {
  CreateRoleRequest,
  DuplicateRoleRequest,
  PermissionGrantValue,
  RoleDetail,
  RoleDetailResponse,
  RoleListResponse,
  UpdateRoleRequest,
} from '@fixflow/contracts';

/**
 * Roles and their permission matrix (P10-T1).
 *
 * The permission model itself lives in `@fixflow/shared` (`evaluatePermissions`,
 * deny-wins). This module is the *editing* surface around it, and it exists to
 * enforce three rules:
 *
 *  1. **A shipped role is read-only** (edgeCases Q22). Renaming, re-granting or
 *     disabling one would let a tenant delete the role that administers its own
 *     workspace, so the door is `duplicate` instead: a copy is a tenant role and
 *     every rule below applies to it.
 *  2. **Nobody decides a permission they do not hold** (edgeCases Q21). Checked
 *     against the actor's *effective* set — the same set the request guards use —
 *     so a delegated role editor cannot hand themselves the capability they were
 *     hired not to have. `allow` and `deny` are both decisions: a deny takes the
 *     permission away from everyone the role touches, which is not less authority
 *     than granting it.
 *  3. **Saving the matrix replaces it.** A merge would make removing a permission
 *     inexpressible without a second endpoint, and the UI saves what is on screen.
 *
 * Nothing here is cached. `requireTenant` reloads the caller's grants on every
 * request, so an edit lands on the holder's next click rather than at the next
 * cache expiry (edgeCases Q20).
 */

/** Appended to a duplicated role's name when the caller does not supply one. */
const COPY_SUFFIX = ' (copy)';
const MAX_ROLE_NAME = 60;

/**
 * A role row as the database hands it over.
 *
 * `updatedAt` is a `Date` here and an ISO string on the wire, so the stored shape
 * is its own type rather than an `Omit` of the response — the compiler is what
 * keeps the two from being confused.
 */
type StoredRole = Omit<RoleDetail, 'memberCount' | 'grants' | 'updatedAt'> & {
  updatedAt: Date;
};

export interface RoleServiceOptions {
  db: Database;
  realtime?: RealtimeEmitter;
}

/**
 * The order the six shipped roles are listed in.
 *
 * By `system_key` rather than by name: names are Arabic display strings, so a
 * name sort would present a different hierarchy in each locale, and the screen
 * should not reorder itself when the user switches language.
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

export class RoleService {
  private readonly db: Database;
  private readonly realtime: RealtimeEmitter | undefined;

  constructor(options: RoleServiceOptions) {
    this.db = options.db;
    this.realtime = options.realtime;
  }

  /** Every role in the tenant with its matrix, plus the catalogue to render. */
  async list(scope: TenantScope): Promise<RoleListResponse> {
    return withTenant(this.db, scope.tenantId, async (tx) => {
      const roleRows = await tx
        .select({
          id: roles.id,
          name: roles.name,
          description: roles.description,
          isSystem: roles.isSystem,
          systemKey: roles.systemKey,
          isDisabled: roles.isDisabled,
          updatedAt: roles.updatedAt,
        })
        .from(roles)
        .where(eq(roles.tenantId, scope.tenantId))
        // System roles first, then the tenant's own, each in a stable order.
        .orderBy(desc(roles.isSystem), SYSTEM_ROLE_ORDER, roles.name);

      // Two bulk reads instead of two per role: a role screen is one page, and an
      // N+1 over a dozen roles is a screen that flickers on a slow connection.
      const grantRows = await tx
        .select({
          roleId: rolePermissions.roleId,
          permission: rolePermissions.permissionKey,
          effect: rolePermissions.effect,
        })
        .from(rolePermissions)
        .where(eq(rolePermissions.tenantId, scope.tenantId));

      const countRows = await tx
        .select({ roleId: memberRoles.roleId, count: sql<number>`count(*)::int` })
        .from(memberRoles)
        .where(eq(memberRoles.tenantId, scope.tenantId))
        .groupBy(memberRoles.roleId);

      const grantsByRole = new Map<string, PermissionGrantValue[]>();
      for (const row of grantRows) {
        const grants = grantsByRole.get(row.roleId) ?? [];
        grants.push({
          permission: row.permission as PermissionGrantValue['permission'],
          effect: row.effect === 'deny' ? 'deny' : 'allow',
        });
        grantsByRole.set(row.roleId, grants);
      }

      const counts = new Map(countRows.map((row) => [row.roleId, row.count]));

      return {
        data: roleRows.map((row) => ({
          ...row,
          updatedAt: row.updatedAt.toISOString(),
          memberCount: counts.get(row.id) ?? 0,
          grants: grantsByRole.get(row.id) ?? [],
        })),
        // The catalogue, not the union of the roles: the matrix must be able to
        // offer a first grant, and a permission no role holds yet is exactly the
        // one an admin is about to hand out.
        catalog: [...PERMISSIONS],
      };
    });
  }

  /** Creates a tenant role. */
  async create(scope: TenantScope, input: CreateRoleRequest): Promise<RoleDetailResponse> {
    this.assertHeld(scope, input.grants);

    return withTenant(this.db, scope.tenantId, async (tx) => {
      const roleId = await this.insertRole(tx, scope.tenantId, {
        name: input.name,
        description: input.description ?? null,
        grants: input.grants,
      });

      return { role: await this.loadRole(tx, scope.tenantId, roleId) };
    });
  }

  /**
   * Copies a role — including a system one — into an editable tenant role.
   *
   * The copy is the answer to "I want the manager role, but without closing
   * requests". The alternative is editing the shipped role in place, which would
   * change what the role means for every org that never asked for it.
   */
  async duplicate(
    scope: TenantScope,
    roleId: string,
    input: DuplicateRoleRequest,
  ): Promise<RoleDetailResponse> {
    return withTenant(this.db, scope.tenantId, async (tx) => {
      const source = await this.loadRole(tx, scope.tenantId, roleId);

      // The copy inherits the source's matrix, so copying *is* a grant: the same
      // rule as editing (edgeCases Q21).
      this.assertHeld(scope, source.grants);

      const created = await this.insertRole(tx, scope.tenantId, {
        name: input.name ?? this.copyName(source.name),
        description: source.description,
        grants: source.grants,
      });

      return { role: await this.loadRole(tx, scope.tenantId, created) };
    });
  }

  /** Edits a tenant role: name, description, matrix, or the disabled flag. */
  async update(
    scope: TenantScope,
    roleId: string,
    input: UpdateRoleRequest,
  ): Promise<RoleDetailResponse> {
    const updatedRole = await withTenant(this.db, scope.tenantId, async (tx) => {
      const existing = await this.findRole(tx, scope.tenantId, roleId);

      if (existing.isSystem) {
        throw new AppError(
          'SYSTEM_ROLE',
          409,
          'الأدوار المدمجة غير قابلة للتعديل. أنشئ نسخة منها لتعديلها.',
          [{ path: 'roleId', message: 'duplicate the system role instead of editing it' }],
        );
      }

      // Authorization covers the whole decision, not only the rows the caller
      // happened to send (edgeCases Q21). Replacing the matrix deletes every
      // existing row, so an omitted permission is a removal, removing a deny is
      // a grant, and toggling isDisabled changes whether the role contributes at
      // all. Compare the union of the old and new matrices against the actor.
      if (input.grants !== undefined || input.isDisabled !== undefined) {
        const before = await this.loadGrants(tx, scope.tenantId, roleId);
        const affected = new Set<string>(before.map((grant) => grant.permission));
        for (const grant of input.grants ?? []) affected.add(grant.permission);
        this.assertHeld(
          scope,
          [...affected].map((permission) => ({
            permission: permission as PermissionGrantValue['permission'],
            effect: 'allow' as const,
          })),
        );
      }

      try {
        await tx
          .update(roles)
          .set({
            ...(input.name === undefined ? {} : { name: input.name }),
            ...(input.description === undefined ? {} : { description: input.description }),
            ...(input.isDisabled === undefined ? {} : { isDisabled: input.isDisabled }),
            updatedAt: new Date(),
          })
          .where(and(eq(roles.tenantId, scope.tenantId), eq(roles.id, roleId)));

        if (input.grants !== undefined) {
          // Replace, not merge: the editor saves what is on screen, and a merge
          // could never express "this permission is gone".
          await tx
            .delete(rolePermissions)
            .where(
              and(eq(rolePermissions.tenantId, scope.tenantId), eq(rolePermissions.roleId, roleId)),
            );
          await this.insertGrants(tx, scope.tenantId, roleId, input.grants);
        }
      } catch (error) {
        throw this.translate(error);
      }

      // A live socket keeps the permission set it was handed at connect time.
      // REST reloads grants on the next request; the socket has to be closed.
      // A rename alone changes no capability, so it does not evict anyone.
      const affectsPermissions = input.grants !== undefined || input.isDisabled !== undefined;
      const holders = affectsPermissions
        ? await tx
            .select({ userId: organizationMembers.userId })
            .from(memberRoles)
            .innerJoin(
              organizationMembers,
              and(
                eq(organizationMembers.tenantId, memberRoles.tenantId),
                eq(organizationMembers.id, memberRoles.memberId),
              ),
            )
            .where(and(eq(memberRoles.tenantId, scope.tenantId), eq(memberRoles.roleId, roleId)))
        : [];

      return {
        role: await this.loadRole(tx, scope.tenantId, roleId),
        userIds: holders.map((row) => row.userId),
      };
    });

    for (const userId of updatedRole.userIds) this.realtime?.evictUser(userId);

    return { role: updatedRole.role };
  }

  /** Inserts the role row and its grants, translating a name collision. */
  private async insertRole(
    tx: Transaction,
    tenantId: string,
    values: { name: string; description: string | null; grants: readonly PermissionGrantValue[] },
  ): Promise<string> {
    try {
      const [row] = await tx
        .insert(roles)
        .values({
          tenantId,
          name: values.name,
          description: values.description,
          // A tenant role, always: `is_system` is set by organization creation.
          isSystem: false,
        })
        .returning({ id: roles.id });

      if (row === undefined) throw new Error('insertRole: insert returned no row');

      await this.insertGrants(tx, tenantId, row.id, values.grants);
      return row.id;
    } catch (error) {
      throw this.translate(error);
    }
  }

  /** Every stored grant for one role, used to authorize a matrix replacement. */
  private async loadGrants(
    tx: Transaction,
    tenantId: string,
    roleId: string,
  ): Promise<PermissionGrantValue[]> {
    const rows = await tx
      .select({ permission: rolePermissions.permissionKey, effect: rolePermissions.effect })
      .from(rolePermissions)
      .where(and(eq(rolePermissions.tenantId, tenantId), eq(rolePermissions.roleId, roleId)));

    return rows.map((row) => ({
      permission: row.permission as PermissionGrantValue['permission'],
      effect: row.effect === 'deny' ? 'deny' : 'allow',
    }));
  }

  private async insertGrants(
    tx: Transaction,
    tenantId: string,
    roleId: string,
    grants: readonly PermissionGrantValue[],
  ): Promise<void> {
    if (grants.length === 0) return;

    await tx.insert(rolePermissions).values(
      grants.map((grant) => ({
        tenantId,
        roleId,
        permissionKey: grant.permission,
        effect: grant.effect,
      })),
    );
  }

  /** One role with its matrix and holder count, or a 404 that says nothing else. */
  private async loadRole(tx: Transaction, tenantId: string, roleId: string): Promise<RoleDetail> {
    const role = await this.findRole(tx, tenantId, roleId);

    const grantRows = await tx
      .select({ permission: rolePermissions.permissionKey, effect: rolePermissions.effect })
      .from(rolePermissions)
      .where(and(eq(rolePermissions.tenantId, tenantId), eq(rolePermissions.roleId, roleId)));

    const [counted] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(memberRoles)
      .where(and(eq(memberRoles.tenantId, tenantId), eq(memberRoles.roleId, roleId)));

    return {
      ...role,
      updatedAt: role.updatedAt.toISOString(),
      memberCount: counted?.count ?? 0,
      grants: grantRows.map((row) => ({
        permission: row.permission as PermissionGrantValue['permission'],
        effect: row.effect === 'deny' ? 'deny' : 'allow',
      })),
    };
  }

  /** The role row, scoped to the tenant. A foreign id is a 404, not a 403. */
  private async findRole(tx: Transaction, tenantId: string, roleId: string): Promise<StoredRole> {
    const [row] = await tx
      .select({
        id: roles.id,
        name: roles.name,
        description: roles.description,
        isSystem: roles.isSystem,
        systemKey: roles.systemKey,
        isDisabled: roles.isDisabled,
        updatedAt: roles.updatedAt,
      })
      .from(roles)
      .where(and(eq(roles.tenantId, tenantId), eq(roles.id, roleId)))
      .limit(1);

    if (row === undefined) {
      throw new AppError('NOT_FOUND', 404, 'الدور غير موجود في هذه المؤسسة.');
    }
    return row;
  }

  /**
   * Refuses a grant the actor does not hold.
   *
   * Checked on `deny` as well: taking a capability away from the people who hold
   * it is authority over that capability, and a role editor without
   * `invoice.manage` should not be able to strip it from Finance.
   */
  private assertHeld(scope: TenantScope, grants: readonly PermissionGrantValue[]): void {
    const missing = [...new Set(grants.map((grant) => grant.permission))].filter(
      (permission) => !scope.permissions.has(permission),
    );
    if (missing.length === 0) return;

    throw new AppError(
      'PERMISSION_NOT_HELD',
      403,
      'لا يمكنك منح أو سحب صلاحية لا تملكها أنت.',
      missing.map((permission) => ({ path: 'grants', message: permission })),
    );
  }

  /** `Source (copy)`, trimmed so a long name cannot exceed the column's limit. */
  private copyName(source: string): string {
    const room = MAX_ROLE_NAME - COPY_SUFFIX.length;
    return `${source.slice(0, room).trimEnd()}${COPY_SUFFIX}`;
  }

  /** Turns a unique violation into the product error it means. */
  private translate(error: unknown): unknown {
    if (isUniqueViolation(error)) {
      return new AppError('ROLE_NAME_TAKEN', 409, 'يوجد دور بهذا الاسم في المؤسسة.', [
        { path: 'name', message: 'a role with this name already exists' },
      ]);
    }
    return error;
  }
}
