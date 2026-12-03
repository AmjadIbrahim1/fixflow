import {
  organizationDirectory,
  organizationMembers,
  organizations,
  slugHistory,
  withTenant,
  type Database,
  type Transaction,
} from '@fixflow/db';
import {
  AppError,
  ORGANIZATION_GRACE_MS,
  mergeOrganizationSettings,
  type OrganizationSettings,
} from '@fixflow/shared';
import { eq, sql } from 'drizzle-orm';

import { isUniqueViolation } from '../../lib/pg-errors.js';

import type { TenantScope } from '../../lib/tenant-scope.js';
import type { RealtimeEmitter } from '../../realtime/emitter.js';
import type { SessionStore } from '../auth/session-store.js';
import type {
  DeleteOrganizationResponse,
  OrganizationSettingsResponse,
  ResolveOrganizationSlugResponse,
  UpdateOrganizationSettingsRequest,
} from '@fixflow/contracts';

/**
 * The organization's own settings, and the way it ends (P10-T3).
 *
 * Three rules shape this module.
 *
 *  1. **The handle is an address, not a label.** Renaming the slug therefore
 *     *reserves* the old one in `slug_history` and answers a redirect from it
 *     (edgeCases Q16). The reservation is a database fact — the slug is that
 *     table's primary key — and the "no slug is both live and historic" rule is
 *     kept by checking the history on every create and rename. No single
 *     constraint can span two tables, so one advisory lock serialises the few
 *     statements that need it; a rename happens a handful of times per tenant
 *     lifetime, and the alternative is a race that makes one address answer two
 *     organizations.
 *  2. **Deleting is two-phase.** `deleted_at` ends access immediately and
 *     `deleted_grace_until` names the day the purge job removes the rows and the
 *     stored objects (edgeCases Q17). The grace window is for support and for a
 *     change of mind — the data still exists, but nobody can reach it.
 *  3. **Nothing here is cached.** Every read runs inside the caller's tenant
 *     transaction, so an edit is visible to the next request by construction
 *     (edgeCases Q20).
 */
export interface OrganizationSettingsServiceOptions {
  db: Database;
  sessions: SessionStore;
  /** Optional so unit tests can build the service without a socket layer. */
  realtime?: RealtimeEmitter;
  now?: () => number;
}

/** A row as the database hands it over: `settings` is still untyped jsonb. */
interface StoredOrganization {
  id: string;
  name: string;
  slug: string;
  timezone: string;
  settings: unknown;
  deletedAt: Date | null;
}

export class OrganizationSettingsService {
  private readonly db: Database;
  private readonly sessions: SessionStore;
  private readonly realtime: RealtimeEmitter | undefined;
  private readonly now: () => number;

  constructor(options: OrganizationSettingsServiceOptions) {
    this.db = options.db;
    this.sessions = options.sessions;
    this.realtime = options.realtime;
    this.now = options.now ?? (() => Date.now());
  }

  /** The settings screen's read: identity plus the typed preferences. */
  async read(scope: TenantScope): Promise<OrganizationSettingsResponse> {
    return withTenant(this.db, scope.tenantId, async (tx) => {
      return toResponse(await this.load(tx, scope.tenantId));
    });
  }

  /**
   * Applies a patch.
   *
   * A slug change reserves the previous handle and moves the directory entry in
   * the same transaction as the rename, so a link written a second later — or a
   * search a second later — cannot see a half-renamed tenant.
   */
  async update(
    scope: TenantScope,
    input: UpdateOrganizationSettingsRequest,
  ): Promise<OrganizationSettingsResponse> {
    const now = new Date(this.now());

    try {
      return await withTenant(this.db, scope.tenantId, async (tx) => {
        const current = await this.load(tx, scope.tenantId);

        if (input.slug !== undefined && input.slug !== current.slug) {
          // Serialise the two-statement invariant across tenants: "this slug is
          // not a former handle of somebody else" is a read, and a rename in
          // another transaction could make it true a millisecond later.
          await tx.execute(
            sql`select pg_advisory_xact_lock(hashtext('fixflow.organization_slug'))`,
          );
          await assertSlugFree(tx, input.slug, scope.tenantId);

          // Reserve the old handle before releasing it. The row survives the
          // rename, so `GET /organizations/resolve/<old>` keeps answering.
          await tx
            .insert(slugHistory)
            .values({ slug: current.slug, organizationId: scope.tenantId })
            .onConflictDoNothing();
        }

        const name = input.name ?? current.name;
        const settings = mergeOrganizationSettings(current.settings, {
          ...(input.defaultLocale === undefined ? {} : { defaultLocale: input.defaultLocale }),
          ...(input.joinApprovalRequired === undefined
            ? {}
            : { joinApprovalRequired: input.joinApprovalRequired }),
          ...(input.autoAssignWorkOrders === undefined
            ? {}
            : { autoAssignWorkOrders: input.autoAssignWorkOrders }),
          ...(input.maxOpenWorkOrdersPerTechnician === undefined
            ? {}
            : { maxOpenWorkOrdersPerTechnician: input.maxOpenWorkOrdersPerTechnician }),
        });

        const [updated] = await tx
          .update(organizations)
          .set({
            name,
            ...(input.slug === undefined ? {} : { slug: input.slug }),
            ...(input.timezone === undefined ? {} : { timezone: input.timezone }),
            settings,
            updatedAt: now,
          })
          .where(eq(organizations.id, scope.tenantId))
          .returning({ id: organizations.id });

        if (updated === undefined) {
          // RLS answered zero rows: the tenant is not the caller's, or it is gone.
          throw new AppError('NOT_FOUND', 404, 'المؤسسة غير موجودة.');
        }

        // The public projection follows the tenant: a directory that still showed
        // the old name is a search result pointing at a workspace that renamed.
        await tx
          .update(organizationDirectory)
          .set({
            name,
            ...(input.slug === undefined ? {} : { slug: input.slug }),
            updatedAt: now,
          })
          .where(eq(organizationDirectory.organizationId, scope.tenantId));

        return toResponse({
          ...current,
          name,
          slug: input.slug ?? current.slug,
          timezone: input.timezone ?? current.timezone,
          settings,
        });
      });
    } catch (error) {
      // The unique index on `organizations.slug` is the only authority on live
      // handles, because RLS hides every other tenant's row from a pre-flight
      // read. The database decides, and its answer is translated here.
      if (isUniqueViolation(error)) {
        throw slugTaken('a live organization already uses this slug');
      }
      throw error;
    }
  }

  /**
   * Ends access now and schedules the purge.
   *
   * Sessions are destroyed **after** the commit: Redis is not part of the
   * transaction, and signing people out of a workspace whose deletion then rolled
   * back would be worse than signing them out a moment late. Sockets are evicted
   * for the same reason a removed member's are (edgeCases Q28) — a live socket is
   * a door that revoking the cookie does not close.
   */
  async scheduleDeletion(scope: TenantScope): Promise<DeleteOrganizationResponse> {
    const now = new Date(this.now());
    const purgeAfter = new Date(now.getTime() + ORGANIZATION_GRACE_MS);

    const memberUserIds = await withTenant(this.db, scope.tenantId, async (tx) => {
      const current = await this.load(tx, scope.tenantId);
      if (current.deletedAt !== null) {
        throw new AppError('ORGANIZATION_DELETED', 410, 'هذه المؤسسة محذوفة بالفعل.');
      }

      await tx
        .update(organizations)
        .set({ deletedAt: now, deletedGraceUntil: purgeAfter, updatedAt: now })
        .where(eq(organizations.id, scope.tenantId));

      // Unfindable immediately: a resident searching the directory must not find
      // a building that has closed, and `join` reads this row as its proof.
      await tx
        .delete(organizationDirectory)
        .where(eq(organizationDirectory.organizationId, scope.tenantId));

      const rows = await tx
        .select({ userId: organizationMembers.userId })
        .from(organizationMembers)
        .where(eq(organizationMembers.tenantId, scope.tenantId));

      return [...new Set(rows.map((row) => row.userId))];
    });

    for (const userId of memberUserIds) {
      await this.sessions.destroyAllForUser(userId);
      this.realtime?.evictUser(userId);
    }

    return { deletedAt: now.toISOString(), purgeAfter: purgeAfter.toISOString() };
  }

  /**
   * Turns a slug into the organization that owns it today (edgeCases Q16).
   *
   * Tenant-free by design: this is the lookup a visitor following a bookmarked
   * link performs, and both tables it reads are deliberately public — the
   * directory because search has to work before membership, the history because
   * a redirect is exactly what the stranger is asking for.
   */
  async resolveSlug(slug: string): Promise<ResolveOrganizationSlugResponse> {
    const [live] = await this.db
      .select({
        id: organizationDirectory.organizationId,
        name: organizationDirectory.name,
        slug: organizationDirectory.slug,
      })
      .from(organizationDirectory)
      .where(eq(organizationDirectory.slug, slug))
      .limit(1);

    if (live !== undefined) {
      return { organization: live, redirected: false };
    }

    const [historic] = await this.db
      .select({ organizationId: slugHistory.organizationId })
      .from(slugHistory)
      .where(eq(slugHistory.slug, slug))
      .limit(1);

    if (historic === undefined) {
      throw new AppError('NOT_FOUND', 404, 'لا توجد مؤسسة بهذا المعرّف.');
    }

    const [organization] = await this.db
      .select({
        id: organizationDirectory.organizationId,
        name: organizationDirectory.name,
        slug: organizationDirectory.slug,
      })
      .from(organizationDirectory)
      .where(eq(organizationDirectory.organizationId, historic.organizationId))
      .limit(1);

    // A former handle of a tenant that was later deleted resolves to nothing:
    // the directory row went with it, and the history is not a directory.
    if (organization === undefined) {
      throw new AppError('NOT_FOUND', 404, 'لا توجد مؤسسة بهذا المعرّف.');
    }

    return { organization, redirected: true };
  }

  /** The tenant row, or a 404 that says nothing about other tenants. */
  private async load(tx: Transaction, tenantId: string): Promise<StoredOrganization> {
    const [row] = await tx
      .select({
        id: organizations.id,
        name: organizations.name,
        slug: organizations.slug,
        timezone: organizations.timezone,
        settings: organizations.settings,
        deletedAt: organizations.deletedAt,
      })
      .from(organizations)
      .where(eq(organizations.id, tenantId))
      .limit(1);

    if (row === undefined) throw new AppError('NOT_FOUND', 404, 'المؤسسة غير موجودة.');
    return row;
  }
}

function toResponse(organization: StoredOrganization): OrganizationSettingsResponse {
  const settings: OrganizationSettings = mergeOrganizationSettings(organization.settings, {});

  return {
    id: organization.id,
    name: organization.name,
    slug: organization.slug,
    timezone: organization.timezone,
    defaultLocale: settings.defaultLocale,
    joinApprovalRequired: settings.joinApprovalRequired,
    autoAssignWorkOrders: settings.autoAssignWorkOrders,
    maxOpenWorkOrdersPerTechnician: settings.maxOpenWorkOrdersPerTechnician,
  };
}

/**
 * Refuses a slug that another tenant used to have.
 *
 * Live handles are checked by the unique index on `organizations.slug`; only the
 * history needs a read, and only because the reservation lives in a different
 * table. A tenant may reclaim its **own** former handle: the history row already
 * belongs to it, so the address is not ambiguous.
 */
async function assertSlugFree(tx: Transaction, slug: string, ownTenantId: string): Promise<void> {
  const [reserved] = await tx
    .select({ organizationId: slugHistory.organizationId })
    .from(slugHistory)
    .where(eq(slugHistory.slug, slug))
    .limit(1);

  if (reserved !== undefined && reserved.organizationId !== ownTenantId) {
    throw slugTaken('this slug was used by another organization and is kept for its old links');
  }
}

function slugTaken(detail: string): AppError {
  return new AppError('SLUG_TAKEN', 409, 'هذا المعرّف (slug) مستخدم بالفعل. اختر معرّفًا آخر.', [
    { path: 'slug', message: detail },
  ]);
}
