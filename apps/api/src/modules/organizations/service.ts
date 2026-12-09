import {
  memberRoles,
  organizationDirectory,
  organizationMembers,
  organizations,
  rolePermissions,
  roles,
  slugHistory,
  withTenant,
  withUser,
  type Database,
} from '@fixflow/db';
import { AppError, SYSTEM_ROLES, uuidv7 } from '@fixflow/shared';
import { eq, or, sql } from 'drizzle-orm';

import { isUniqueViolation } from '../../lib/pg-errors.js';
import { requireSession } from '../../lib/require-session.js';

import type { SessionStore } from '../auth/session-store.js';
import type {
  CreateOrganizationRequest,
  CreateOrganizationResponse,
  OrganizationSearchQuery,
  OrganizationSearchResponse,
} from '@fixflow/contracts';

/**
 * Organizations: the tenant itself, and the directory that makes one findable.
 *
 * Two rules shape this module.
 *
 * 1. **Creating an organization is the only way a tenant comes into existence**,
 *    and it must leave a working administrator behind. The creator is inserted as
 *    an `active` member holding the `org_admin` system role with all eighteen
 *    permissions, in the same transaction as the tenant and its six roles — a
 *    half-created tenant would be a workspace nobody can administer.
 *
 * 2. **A stranger may learn exactly three things about a tenant**: its id, name,
 *    and slug. That is what `organization_directory` stores; the `organizations`
 *    row itself is protected by forced row-level security and stays invisible
 *    until the caller is a member (edgeCases Q9).
 */

/** Hard cap on search results; the endpoint is a directory, not a listing. */
const SEARCH_LIMIT = 10;

export interface OrganizationServiceOptions {
  db: Database;
  sessions: SessionStore;
}

export class OrganizationService {
  private readonly db: Database;
  private readonly sessions: SessionStore;

  constructor(options: OrganizationServiceOptions) {
    this.db = options.db;
    this.sessions = options.sessions;
  }

  /**
   * Searches the public directory.
   *
   * Unauthenticated and tenant-free by design: this is the query a resident runs
   * *before* they belong anywhere, so it cannot depend on a tenant context. It
   * reads only the directory table, which holds nothing else to leak.
   *
   * `lower(name) like '%q%'` rather than trigram: the corpus is a handful of
   * buildings, and `pg_trgm` would add an extension dependency for a query an
   * index on `lower(name)` already serves.
   */
  async search(input: OrganizationSearchQuery): Promise<OrganizationSearchResponse> {
    const needle = input.q.trim().toLowerCase();
    if (needle.length < 2) {
      throw new AppError('VALIDATION_ERROR', 400, 'اكتب حرفين على الأقل للبحث.', [
        { path: 'q', message: 'at least 2 characters' },
      ]);
    }

    const rows = await this.db
      .select({
        id: organizationDirectory.organizationId,
        name: organizationDirectory.name,
        slug: organizationDirectory.slug,
      })
      .from(organizationDirectory)
      .where(
        or(
          sql`lower(${organizationDirectory.name}) like ${`%${needle}%`}`,
          eq(organizationDirectory.slug, needle),
        ),
      )
      .orderBy(organizationDirectory.name)
      .limit(SEARCH_LIMIT);

    return { results: rows };
  }

  /**
   * Creates a tenant and its first administrator.
   *
   * The id is generated here rather than by the column default because row-level
   * security on `organizations` is `id = current_tenant`: the row can only be
   * inserted once the transaction's tenant context *is* that id, so the id has to
   * exist before the insert.
   */
  async create(
    sessionId: string | null,
    input: CreateOrganizationRequest,
  ): Promise<CreateOrganizationResponse> {
    const session = await requireSession(this.sessions, sessionId);

    // Rule R1: one live membership per user. Suspended rows do not count — a
    // person who left an organization may found or join another.
    const existing = await withUser(this.db, session.userId, (tx) =>
      tx
        .select({ status: organizationMembers.status })
        .from(organizationMembers)
        .where(eq(organizationMembers.userId, session.userId)),
    );
    if (existing.some((row) => row.status === 'pending' || row.status === 'active')) {
      throw new AppError(
        'SINGLE_MEMBERSHIP',
        409,
        'لديك عضوية قائمة بالفعل. لا يمكنك إنشاء مؤسسة أخرى في هذه المرحلة.',
      );
    }

    const organizationId = uuidv7();
    const name = input.name.trim();
    const slug = input.slug.trim();

    /**
     * A slug another tenant used to have is not available (P10-T3).
     *
     * The unique index on `organizations.slug` only protects live handles; a
     * former one lives in `slug_history` and must stay reserved, or a link a
     * resident saved before the rename would resolve to a different organization
     * than the one they saved it for (edgeCases Q16). Reading the history needs no
     * tenant context: the table is deliberately public.
     */
    try {
      const created = await withTenant(this.db, organizationId, async (tx) => {
        // Same lock and same transaction as a rename: "live for this tenant and
        // historic for another" is a two-table invariant, and checking history
        // outside this transaction let a rename commit between the check and the
        // insert, handing a retired address to a new tenant.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext('fixflow.organization_slug'))`);
        const reserved = await tx
          .select({ slug: slugHistory.slug })
          .from(slugHistory)
          .where(eq(slugHistory.slug, slug))
          .limit(1);

        if (reserved.length > 0) {
          throw new AppError(
            'SLUG_TAKEN',
            409,
            'هذا المعرّف (slug) مستخدم بالفعل. اختر معرّفًا آخر.',
            [
              {
                path: 'slug',
                message: 'this slug was used by another organization and is kept for its old links',
              },
            ],
          );
        }

        const [organization] = await tx
          .insert(organizations)
          .values({
            id: organizationId,
            name,
            slug,
            ...(input.timezone !== undefined ? { timezone: input.timezone } : {}),
          })
          .returning({
            id: organizations.id,
            name: organizations.name,
            slug: organizations.slug,
          });
        if (!organization) throw new Error('createOrganization: insert returned no row');

        // The public projection, written in the same transaction: a tenant that
        // exists but cannot be found is a dead end for the residents who need it.
        await tx
          .insert(organizationDirectory)
          .values({ organizationId: organization.id, name: organization.name, slug });

        const createdRoles = await tx
          .insert(roles)
          .values(
            SYSTEM_ROLES.map((definition) => ({
              tenantId: organization.id,
              name: definition.name,
              description: definition.description,
              isSystem: true,
              systemKey: definition.key,
            })),
          )
          .returning({ id: roles.id, systemKey: roles.systemKey });

        const adminRole = createdRoles.find((role) => role.systemKey === 'org_admin');
        if (!adminRole) throw new Error('createOrganization: org_admin role was not created');

        /**
         * Every system role's documented grants, not just the administrator's.
         *
         * A resident holding nothing cannot report a leak, so the core workflow
         * would depend on a tenant admin visiting the role editor first — a step
         * a demo (and most real trials) never takes. `SYSTEM_ROLES` states exactly
         * which permissions a role ships with; this writes that statement down.
         */
        const grantRows = createdRoles.flatMap((role) => {
          const definition = SYSTEM_ROLES.find((candidate) => candidate.key === role.systemKey);
          return (definition?.grants ?? []).map((grant) => ({
            tenantId: organization.id,
            roleId: role.id,
            permissionKey: grant.permission,
            effect: grant.effect,
          }));
        });

        if (grantRows.length > 0) {
          await tx.insert(rolePermissions).values(grantRows);
        }

        const [membership] = await tx
          .insert(organizationMembers)
          .values({
            tenantId: organization.id,
            userId: session.userId,
            status: 'active',
            joinedAt: new Date(),
          })
          .returning({ id: organizationMembers.id });
        if (!membership) throw new Error('createOrganization: membership insert returned no row');

        await tx.insert(memberRoles).values({
          tenantId: organization.id,
          memberId: membership.id,
          roleId: adminRole.id,
        });

        return {
          organization,
          membershipId: membership.id,
          roleId: adminRole.id,
        };
      });

      // The caller's session now belongs somewhere. Written after the commit
      // because Redis cannot join the transaction; the route re-issues the cookie
      // with the same session id, so the browser is not signed out by progress.
      await this.sessions.setActiveTenant(session, organizationId);

      return created;
    } catch (error) {
      // The slug is unique platform-wide, so two tenants cannot share a public
      // URL. The database decides that, not a pre-flight SELECT that two
      // simultaneous requests would both pass.
      if (isUniqueViolation(error)) {
        throw new AppError('SLUG_TAKEN', 409, 'هذا المعرّف (slug) مستخدم بالفعل. اختر معرّفًا آخر.');
      }
      throw error;
    }
  }
}
