import {
  assets,
  buildings,
  maintenanceCategories,
  maintenanceRequests,
  nextRequestCode,
  organizationMembers,
  properties,
  relatedRequests,
  units,
  users,
  withTenant,
  type Database,
  type Transaction,
} from '@fixflow/db';
import {
  AppError,
  assertTransition,
  type PermissionKey,
  type RequestActor,
  type RequestPriority,
  type RequestStatus,
} from '@fixflow/shared';
import { and, asc, desc, eq, gte, isNull, lte, or, sql } from 'drizzle-orm';

import { DEFAULT_PAGE_SIZE, decodeCursor, paginate } from '../../lib/cursor.js';
import { notFound } from '../../lib/tenant-rows.js';
import {
  announceNotifications,
  notifyRequestCreated,
  notifyStatusChange,
} from '../notifications/producer.js';
import {
  applyRequestStatus,
  badgeFor,
  badgesFor,
  restartClockForReopen,
  startClock,
} from '../sla/service.js';

import { isStaff, recordEvent, requireVisibleRequest } from './activity.js';
import { findMatchingUnitIds, normalizeSearchQuery, requestSearchCondition } from './search.js';

import type { RateLimiter } from '../../lib/rate-limiter.js';
import type { TenantCache } from '../../lib/tenant-cache.js';
import type { TenantScope } from '../../lib/tenant-scope.js';
import type { RealtimeEmitter } from '../../realtime/emitter.js';
import type { NotificationScheduler } from '../notifications/producer.js';
import type {
  CancelRequestRequest,
  CreateRequestRequest,
  RelatedRequestRequest,
  ReopenRequestRequest,
  RequestDetailResponse,
  RequestListQuery,
  RequestListResponse,
  RequestSlaBadge,
  RequestSummary,
  UpdateRequestRequest,
  UpdateRequestStatusRequest,
} from '@fixflow/contracts';
import type { SQL } from 'drizzle-orm';

/** How long a closed request may be reopened (edgeCases Q43). */
const REOPEN_WINDOW_DAYS = 7;

/** Statuses in which editing stops (edgeCases Q41: edits stop at Resolved). */
const EDITABLE_STATUSES: ReadonlySet<string> = new Set([
  'pending',
  'assigned',
  'in_progress',
  'waiting_parts',
]);

/** The columns every request response is built from. */
const requestSelection = {
  id: maintenanceRequests.id,
  code: maintenanceRequests.code,
  title: maintenanceRequests.title,
  description: maintenanceRequests.description,
  status: maintenanceRequests.status,
  priority: maintenanceRequests.priority,
  source: maintenanceRequests.source,
  isEmergency: maintenanceRequests.isEmergency,
  propertyId: maintenanceRequests.propertyId,
  unitId: maintenanceRequests.unitId,
  categoryId: maintenanceRequests.categoryId,
  assetId: maintenanceRequests.assetId,
  requesterMemberId: maintenanceRequests.requesterMemberId,
  requesterName: users.name,
  version: maintenanceRequests.version,
  reopenCount: maintenanceRequests.reopenCount,
  closedAt: maintenanceRequests.closedAt,
  cancelledReason: maintenanceRequests.cancelledReason,
  createdAt: maintenanceRequests.createdAt,
  updatedAt: maintenanceRequests.updatedAt,
};

interface RequestRow {
  id: string;
  code: string;
  title: string;
  description: string;
  status: string;
  priority: string;
  source: string;
  isEmergency: boolean;
  propertyId: string;
  unitId: string | null;
  categoryId: string | null;
  assetId: string | null;
  requesterMemberId: string;
  requesterName: string;
  version: number;
  reopenCount: number;
  closedAt: Date | null;
  cancelledReason: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Maintenance requests (P5-T3).
 *
 * The module that turns the status machine into routes. Four rules shape it, and
 * each is a decision rather than an implementation detail:
 *
 *  1. **Who a request belongs to is a membership, and visibility follows
 *     permission.** A caller with `request.view_all` sees the tenant's queue; a
 *     resident sees their own rows and nothing else — including in `get`, where
 *     somebody else's request answers `404`, not `403`, so an id never becomes an
 *     existence oracle across residents.
 *  2. **The status machine is the only door for status changes.** `cancel` and
 *     `reopen` call `assertTransition` with an actor derived from permissions; no
 *     route writes `status` from a request body.
 *  3. **Editing stops when the work is settled.** A resolved, closed, rejected, or
 *     cancelled request cannot be rewritten; its timeline is the record of what
 *     was said (E41). The one way back is `reopen`, its own decision with its own
 *     reason.
 *  4. **Every write leaves an event.** Created, updated (with before/after for
 *     the fields that changed), status changed. The timeline is built from these
 *     rather than reconstructed from columns that have since moved on.
 */
export interface MaintenanceServiceOptions {
  db: Database;
  /** Per-member ceiling on request creation (edgeCases Q39). */
  createLimiter?: RateLimiter;
  /**
   * Requests one tenant may ever hold, for a sandbox demo (P13-T6 / edge Q100).
   *
   * Per **tenant**, not per deployment: one visitor's hundred requests must not
   * spend another visitor's quota, and the sandbox tenant's own settings carry
   * the number. Absent in a normal deployment, which is why the check never runs
   * outside demo mode.
   */
  requestQuota?: number | undefined;
  /**
   * Queues the batched notification email (P8-T3).
   *
   * Optional so a service built for a unit test does not need a queue: without it
   * the in-app rows are still written inside the transaction, which is the part
   * that must never be skipped.
   */
  notifications?: NotificationScheduler;
  /**
   * Publishes realtime hints after the transaction commits (P8-T4).
   *
   * Optional for the same reason the scheduler is: a unit test built without a
   * socket layer should not have to invent one. Every publish is a hint — the
   * client refetches — so a missing emitter costs freshness, never correctness.
   */
  realtime?: RealtimeEmitter;
  /**
   * Invalidates the tenant's cached dashboard (P9-T1).
   *
   * A request that appears, moves, or is withdrawn changes numbers the dashboard
   * serves from cache, so every committed write that does one of those things bumps
   * the tenant's cache generation. Optional: a service built for a unit test simply
   * has no dashboard to invalidate.
   */
  dashboardCache?: TenantCache;
  /**
   * Reports a failure that happens *after* the business write committed.
   *
   * The in-app row is the durable half of a notification; the emailed digest is a
   * queue away. A queue outage must not turn a committed status change into a 500
   * (the caller would retry into `409 STALE_VERSION`), so this is where the
   * operator hears about the email half that could not be scheduled.
   */
  onBackgroundError?: (error: unknown, context: string) => void;
}

export class MaintenanceService {
  private readonly db: Database;
  private readonly createLimiter: RateLimiter | undefined;
  private readonly requestQuota: number | undefined;
  private readonly notifications: NotificationScheduler | undefined;
  private readonly realtime: RealtimeEmitter | undefined;
  private readonly dashboardCache: TenantCache | undefined;
  private readonly onBackgroundError: ((error: unknown, context: string) => void) | undefined;

  constructor(options: MaintenanceServiceOptions) {
    this.db = options.db;
    this.createLimiter = options.createLimiter;
    this.requestQuota = options.requestQuota;
    this.notifications = options.notifications;
    this.realtime = options.realtime;
    this.dashboardCache = options.dashboardCache;
    this.onBackgroundError = options.onBackgroundError;
  }

  async create(scope: TenantScope, input: CreateRequestRequest): Promise<RequestDetailResponse> {
    if (this.createLimiter !== undefined) {
      // Keyed on the membership, not the address: a shared office must not lock
      // out a colleague, and one resident hammering "submit" is the abuse case.
      await this.createLimiter.consume(`request-create|${scope.membershipId}`);
    }

    // Post-commit work is tracked outside the transaction; see `setStatus`.
    const outcome: { created: Awaited<ReturnType<typeof notifyRequestCreated>> } = {
      created: [],
    };

    const detail = await withTenant(this.db, scope.tenantId, async (tx) => {
      /**
       * Sandbox quota (P13-T6 / edge Q100), inside the transaction that writes
       * the request.
       *
       * `429` rather than `403`: the caller is allowed to create requests — they
       * have simply spent a demo allowance — and the response says so with a
       * stable code the UI can translate.
       *
       * **The count and the insert are serialised per tenant.** Under READ
       * COMMITTED, five simultaneous creates all read the same "24 of 25" and all
       * commit, which is what the scan demonstrated: 29 rows against a stated
       * allowance of 25. The advisory lock is transaction-scoped, so commit or
       * rollback releases it and it cannot leak; it runs on the demo path only.
       */
      if (this.requestQuota !== undefined) {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtext(${`fixflow.demo_quota:${scope.tenantId}`}))`,
        );

        const [row] = await tx
          .select({ value: sql<number>`count(*)::int` })
          .from(maintenanceRequests)
          .where(eq(maintenanceRequests.tenantId, scope.tenantId));

        if ((row?.value ?? 0) >= this.requestQuota) {
          throw AppError.fromCode(
            'DEMO_QUOTA_EXCEEDED',
            `This demo workspace has used its ${this.requestQuota} requests.`,
          );
        }
      }

      await requireProperty(tx, scope.tenantId, input.propertyId);

      if (input.unitId !== undefined) {
        await requireUnitOfProperty(tx, scope.tenantId, input.unitId, input.propertyId);
      }

      // R4: the category *suggests* the priority, so a resident picking "Gas leak"
      // does not also have to judge severity. It is a starting value — the manager
      // can change it, and the SLA is computed from whatever is stored at the time.
      const category =
        input.categoryId === undefined
          ? undefined
          : await requireCategory(tx, scope.tenantId, input.categoryId);

      if (input.assetId !== undefined) {
        await requireAssetOfProperty(tx, scope.tenantId, input.assetId, input.propertyId);
      }

      /**
       * Filing on somebody else's behalf (edgeCases Q33).
       *
       * The case is a manager reporting a fault in a unit nobody lives in. The
       * permission is checked *here* rather than trusted from the schema: sending
       * the field without `request.create_on_behalf` is refused, not ignored,
       * because a silently dropped field is how a UI ships a control that looks
       * like it works.
       *
       * `source` becomes `staff` for exactly this path, so an analyst can tell a
       * resident's own report from one a colleague opened for them without
       * inferring it from who the manager was.
       *
       * **Permission first, existence second, and the order matters.** Reversing
       * them would let a caller without the permission read the error to learn
       * whether a membership id exists in this tenant: `404` versus `403` is a
       * one-bit oracle, and enumerating a roster one guess at a time is what such
       * an oracle is for.
       */
      let requesterMemberId = scope.membershipId;
      if (input.requesterMemberId !== undefined && input.requesterMemberId !== scope.membershipId) {
        if (!scope.permissions.has('request.create_on_behalf')) {
          throw new AppError('FORBIDDEN', 403, 'لا تملك صلاحية إنشاء طلب بالنيابة عن شخص آخر.', [
            { path: 'requesterMemberId', message: 'requires request.create_on_behalf' },
          ]);
        }
        await requireMemberOfTenant(tx, scope.tenantId, input.requesterMemberId);
        requesterMemberId = input.requesterMemberId;
      }

      const code = await nextRequestCode(tx, scope.tenantId);

      const [row] = await tx
        .insert(maintenanceRequests)
        .values({
          tenantId: scope.tenantId,
          code,
          propertyId: input.propertyId,
          ...(input.unitId !== undefined ? { unitId: input.unitId } : {}),
          ...(input.categoryId !== undefined ? { categoryId: input.categoryId } : {}),
          ...(input.assetId !== undefined ? { assetId: input.assetId } : {}),
          requesterMemberId,
          title: input.title,
          description: input.description,
          ...(category !== undefined ? { priority: category.defaultPriority } : {}),
          // A resident raising their own request is `web`; `staff` is when it was
          // filed for somebody else, which is what `requesterMemberId` above
          // decides. The two cannot disagree because they are set together.
          source: requesterMemberId === scope.membershipId ? 'web' : 'staff',
          ...(input.isEmergency !== undefined ? { isEmergency: input.isEmergency } : {}),
        })
        .returning({ id: maintenanceRequests.id });

      if (!row) throw new Error('createRequest: insert returned no row');

      // The clock starts with the request, using whatever policy covers its
      // category *now* (P7-T3). A tenant with no policy gets no clock: inventing a
      // default would attribute a promise the organization never made.
      const instance = await startClock(tx, scope.tenantId, {
        requestId: row.id,
        categoryId: input.categoryId ?? null,
        priority: (category?.defaultPriority ?? 'medium') as RequestPriority,
        startedAt: new Date(),
      });

      await recordEvent(tx, scope, row.id, 'created', {
        code,
        isEmergency: input.isEmergency ?? false,
        ...(instance !== null
          ? {
              slaPolicyVersion: instance.policyVersion,
              slaResolutionDueAt: instance.resolutionDueAt,
            }
          : {}),
      });

      // Inside the transaction: a request that rolled back must not leave the
      // dispatchers' inboxes claiming it exists.
      outcome.created = await notifyRequestCreated(tx, {
        tenantId: scope.tenantId,
        actorMemberId: scope.membershipId,
        requestId: row.id,
      });

      return loadDetail(tx, scope, row.id);
    });

    await announceNotifications({
      created: outcome.created,
      tenantId: scope.tenantId,
      requestId: detail.request.id,
      notifications: this.notifications,
      realtime: this.realtime,
      onBackgroundError: this.onBackgroundError,
    });

    await this.dashboardCache?.touch(scope.tenantId);

    // After the commit: staff see the queue move and the requester sees their own
    // row appear, but nobody else in the tenant is told a neighbour filed a
    // request (see `realtimeAudience`).
    this.realtime?.publish({
      type: 'request.created',
      tenantId: scope.tenantId,
      requestId: detail.request.id,
      requesterMemberId: detail.request.requesterMemberId,
      code: detail.request.code,
      status: detail.request.status,
    });

    return detail;
  }

  async list(scope: TenantScope, query: RequestListQuery): Promise<RequestListResponse> {
    const limit = query.limit ?? DEFAULT_PAGE_SIZE;
    const cursor = query.cursor === undefined ? null : decodeCursor(query.cursor);
    const seesEverything = canSeeEverything(scope.permissions);

    const filters: SQL[] = [isNull(maintenanceRequests.deletedAt)];

    // The scope, not the query string, decides what is visible. A resident's
    // `requesterId` filter can therefore only ever narrow their own rows.
    if (!seesEverything || query.mine === true) {
      filters.push(eq(maintenanceRequests.requesterMemberId, scope.membershipId));
    }
    if (query.requesterId !== undefined && seesEverything) {
      filters.push(eq(maintenanceRequests.requesterMemberId, query.requesterId));
    }
    if (query.status !== undefined) filters.push(eq(maintenanceRequests.status, query.status));
    if (query.priority !== undefined)
      filters.push(eq(maintenanceRequests.priority, query.priority));
    if (query.categoryId !== undefined) {
      filters.push(eq(maintenanceRequests.categoryId, query.categoryId));
    }
    if (query.unitId !== undefined) filters.push(eq(maintenanceRequests.unitId, query.unitId));
    if (query.propertyId !== undefined) {
      filters.push(eq(maintenanceRequests.propertyId, query.propertyId));
    }
    if (query.from !== undefined) {
      filters.push(gte(maintenanceRequests.createdAt, new Date(query.from)));
    }
    if (query.to !== undefined) {
      filters.push(lte(maintenanceRequests.createdAt, new Date(query.to)));
    }
    // Arabic-aware: the term is normalized in SQL and the stored side is a
    // generated normalized column. The unit label lives in another table, so its
    // matches are resolved inside the transaction (see `search.ts`).
    const searchTerm = normalizeSearchQuery(query.q);
    if (cursor !== null) {
      filters.push(
        sql`(${maintenanceRequests.createdAt}, ${maintenanceRequests.id}) < (${new Date(cursor.t)}, ${cursor.i}::uuid)`,
      );
    }

    return withTenant(this.db, scope.tenantId, async (tx) => {
      const scopedFilters = [...filters];
      if (searchTerm !== null) {
        const unitIds = await findMatchingUnitIds(tx, searchTerm);
        scopedFilters.push(requestSearchCondition(searchTerm, unitIds));
      }

      const rows = await tx
        .select(requestSelection)
        .from(maintenanceRequests)
        .innerJoin(
          organizationMembers,
          and(
            eq(organizationMembers.id, maintenanceRequests.requesterMemberId),
            eq(organizationMembers.tenantId, maintenanceRequests.tenantId),
          ),
        )
        .innerJoin(users, eq(users.id, organizationMembers.userId))
        .where(and(eq(maintenanceRequests.tenantId, scope.tenantId), ...scopedFilters))
        .orderBy(desc(maintenanceRequests.createdAt), desc(maintenanceRequests.id))
        .limit(limit + 1);

      // The page, not the cursor boundary: `paginate` reads the extra row to decide
      // whether a next page exists and then discards it, so fetching a badge for all
      // `limit + 1` would do work for a row nobody sees.
      const page = rows.slice(0, limit);
      const badges = await badgesFor(
        tx,
        scope.tenantId,
        page.map((row) => row.id),
        new Date(),
      );

      return paginate(rows, limit, (row) => mapRequest(row, badges.get(row.id) ?? null));
    });
  }

  async get(scope: TenantScope, requestId: string): Promise<RequestDetailResponse> {
    return withTenant(this.db, scope.tenantId, (tx) => loadDetail(tx, scope, requestId));
  }

  /**
   * Whether this caller may see this request, as a boolean.
   *
   * The socket layer asks this before joining a `request:` room (P8-T4). It
   * delegates to the same visibility loader the REST detail endpoint uses, so
   * "visible over HTTP" and "visible over the socket" cannot drift apart; the
   * loader's `404` becomes `false` because the socket only needs a yes/no, and the
   * subscription ack answers the same `NOT_FOUND` the endpoint would.
   */
  async canView(scope: TenantScope, requestId: string): Promise<boolean> {
    return withTenant(this.db, scope.tenantId, async (tx) => {
      try {
        await requireVisibleRequest(tx, scope, requestId);
        return true;
      } catch {
        // Any refusal — not found, not yours, deleted — is the same answer here.
        return false;
      }
    });
  }

  async update(
    scope: TenantScope,
    requestId: string,
    input: UpdateRequestRequest,
  ): Promise<RequestDetailResponse> {
    let changed = false;

    const detail = await withTenant(this.db, scope.tenantId, async (tx) => {
      const existing = await loadVisibleRequest(tx, scope, requestId);
      assertCanWriteRequest(scope, existing);

      if (!EDITABLE_STATUSES.has(existing.status)) {
        throw new AppError('ILLEGAL_TRANSITION', 409, 'لا يمكن تعديل طلب تمت معالجته.', [
          { path: 'status', message: `a ${existing.status} request cannot be edited` },
        ]);
      }
      if (input.version !== undefined && input.version !== existing.version) {
        throw staleRequestVersion(existing.version);
      }
      if (input.categoryId !== undefined && input.categoryId !== null) {
        await requireCategory(tx, scope.tenantId, input.categoryId);
      }

      const changes: Record<string, { from: unknown; to: unknown }> = {};
      if (input.title !== undefined && input.title !== existing.title) {
        changes['title'] = { from: existing.title, to: input.title };
      }
      if (input.description !== undefined && input.description !== existing.description) {
        changes['description'] = { from: existing.description, to: input.description };
      }
      if (input.priority !== undefined && input.priority !== existing.priority) {
        changes['priority'] = { from: existing.priority, to: input.priority };
      }
      if (input.categoryId !== undefined && input.categoryId !== existing.categoryId) {
        changes['categoryId'] = { from: existing.categoryId, to: input.categoryId };
      }

      if (Object.keys(changes).length === 0) {
        // Nothing changed: no write, no event. A timeline entry that says "edited"
        // with no diff is noise in every future investigation.
        return loadDetail(tx, scope, requestId);
      }

      // Conditioned on the version that was read, not merely `id`. Checking the
      // version in JavaScript alone is check-then-act: two writers holding the same
      // version both pass the check under READ COMMITTED and the second silently
      // overwrites the first, which is precisely the lost update this column exists
      // to prevent. Zero rows written means somebody else got there first.
      const [written] = await tx
        .update(maintenanceRequests)
        .set({
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.priority !== undefined ? { priority: input.priority } : {}),
          ...(input.categoryId !== undefined ? { categoryId: input.categoryId } : {}),
          version: existing.version + 1,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(maintenanceRequests.tenantId, scope.tenantId),
            eq(maintenanceRequests.id, requestId),
            eq(maintenanceRequests.version, existing.version),
          ),
        )
        .returning({ id: maintenanceRequests.id });

      if (!written) throw staleRequestVersion(existing.version);
      changed = true;

      await recordEvent(tx, scope, requestId, 'updated', { changes });
      return loadDetail(tx, scope, requestId);
    });

    // An edit with no diff writes nothing and announces nothing: a refetch hint
    // for a no-op is noise in every open tab.
    if (changed) {
      this.realtime?.publish({
        type: 'request.updated',
        tenantId: scope.tenantId,
        requestId: detail.request.id,
        requesterMemberId: detail.request.requesterMemberId,
        status: detail.request.status,
      });

      // A priority edit changes the critical-open count; a title edit changes
      // nothing, but one extra INCR on a rare write is cheaper than a stale card.
      await this.dashboardCache?.touch(scope.tenantId);
    }

    return detail;
  }

  /**
   * Applies one legal move from the status table (P6-T6).
   *
   * The Kanban board needs a door for "put this request in the state I dragged it
   * to". Until now only `cancel` and `reopen` could change a status, and both are
   * decisions with their own rules; this route is the generic one, and it adds
   * nothing the machine does not already allow:
   *
   *  - the edge must exist **for this actor** (`assertTransition`),
   *  - a reason is required where the table says so,
   *  - a stale `version` loses with `409 STALE_VERSION`,
   *  - **a closed request is out of scope**: coming back from `closed` is `reopen`,
   *    which owns the seven-day window. A second door would be how the window gets
   *    bypassed.
   */
  async setStatus(
    scope: TenantScope,
    requestId: string,
    input: UpdateRequestStatusRequest,
  ): Promise<RequestDetailResponse> {
    // Tracked outside the transaction because the email is scheduled *after* the
    // commit: a queued job for a transaction that rolled back would fetch nothing,
    // but a job for a request that was never saved is still a lie in the queue.
    // The tracked value lives in an object because TypeScript does not track
    // assignments made inside the transaction closure: a plain `let` stays
    // narrowed to its initial `[]` at the publish site.
    const outcome: { created: Awaited<ReturnType<typeof notifyStatusChange>> } = { created: [] };

    const result = await withTenant(this.db, scope.tenantId, async (tx) => {
      const existing = await loadVisibleRequest(tx, scope, requestId);

      if (existing.status === 'closed') {
        throw new AppError('ILLEGAL_TRANSITION', 409, 'الطلب مغلق: استخدم إعادة الفتح.', [
          {
            path: 'status',
            message: 'reopening a closed request goes through the reopen operation',
          },
        ]);
      }

      if (input.version !== existing.version) {
        throw staleRequestVersion(existing.version);
      }

      // Moving to `closed` is the settlement a manager may be denied (see
      // `request.close`). Checking it here rather than on the route is what makes
      // the grant mean something: `request.assign` lets a dispatcher move work
      // around, but closing the ticket is its own decision — a custom role can hold
      // the first without the second, which is the case the catalogue documents.
      if (input.status === 'closed' && !scope.permissions.has('request.close')) {
        throw new AppError('FORBIDDEN', 403, 'تحتاج صلاحية إغلاق الطلبات.', [
          { path: 'status', message: 'closing a request requires request.close' },
        ]);
      }

      const options = input.reason !== undefined ? { reason: input.reason } : {};
      assertTransition(existing.status as RequestStatus, input.status, actorOf(scope), options);

      const now = new Date();
      // Same compare-and-set as `update`: the version is part of the predicate so a
      // concurrent move cannot slip between the read and the write.
      const [written] = await tx
        .update(maintenanceRequests)
        .set({
          status: input.status,
          // `resolved_at` describes the state, not the history: leaving `resolved`
          // for any other status clears it, otherwise a request sent back to
          // `in_progress` keeps claiming it was resolved.
          resolvedAt: input.status === 'resolved' ? now : null,
          ...(input.status === 'closed' ? { closedAt: now } : {}),
          version: existing.version + 1,
          updatedAt: now,
        })
        .where(
          and(
            eq(maintenanceRequests.tenantId, scope.tenantId),
            eq(maintenanceRequests.id, requestId),
            eq(maintenanceRequests.version, existing.version),
          ),
        )
        .returning({ id: maintenanceRequests.id });

      if (!written) throw staleRequestVersion(existing.version);

      await recordEvent(tx, scope, requestId, 'status_changed', {
        from: existing.status,
        to: input.status,
        ...(input.reason !== undefined ? { reason: input.reason } : {}),
      });

      // In-app, inside the transaction: a status change the requester cannot see
      // is a request they have to poll for. The requester is told, and never told
      // about their own action.
      outcome.created = await notifyStatusChange(tx, {
        tenantId: scope.tenantId,
        actorMemberId: scope.membershipId,
        requesterMemberId: existing.requesterMemberId,
        requestId,
        status: input.status,
        version: existing.version + 1,
      });

      // The clock follows the status: In Progress answers, a pausing status stops
      // it, Resolved/Closed freezes it, Rejected/Cancelled leaves it open for the
      // scanner to stop counting. `now` is passed rather than re-read inside so the
      // row's `updated_at` and the clock agree to the millisecond.
      await applyRequestStatus(tx, scope.tenantId, requestId, input.status, now);

      return loadDetail(tx, scope, requestId);
    });

    // Committed. The helper reports a queue outage instead of failing the
    // mutation, and publishes a hint per row that actually exists.
    await announceNotifications({
      created: outcome.created,
      tenantId: scope.tenantId,
      requestId,
      notifications: this.notifications,
      realtime: this.realtime,
      onBackgroundError: this.onBackgroundError,
    });

    this.realtime?.publish({
      type: 'request.updated',
      tenantId: scope.tenantId,
      requestId: result.request.id,
      requesterMemberId: result.request.requesterMemberId,
      status: result.request.status,
    });

    await this.dashboardCache?.touch(scope.tenantId);

    return result;
  }

  /**
   * Cancels a request with a reason from the fixed vocabulary (Q24).
   *
   * Cancelling is a *status* change, so it goes through the same machine as every
   * other one: a technician may not cancel (they are not the organization), a
   * resident may cancel their own, and a settled request cannot be cancelled at
   * all.
   */
  async cancel(
    scope: TenantScope,
    requestId: string,
    input: CancelRequestRequest,
  ): Promise<RequestDetailResponse> {
    const detail = await withTenant(this.db, scope.tenantId, async (tx) => {
      const existing = await loadVisibleRequest(tx, scope, requestId);
      const actor = actorOf(scope);

      assertTransition(existing.status as RequestStatus, 'cancelled', actor, {
        reason: input.reason,
      });

      // Conditioned on the status the transition was decided against: two callers
      // cancelling at once must not both write, and the loser should be told the
      // request moved rather than believing their cancel applied.
      const [cancelled] = await tx
        .update(maintenanceRequests)
        .set({
          status: 'cancelled',
          cancelledReason: input.reason,
          version: existing.version + 1,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(maintenanceRequests.tenantId, scope.tenantId),
            eq(maintenanceRequests.id, requestId),
            eq(maintenanceRequests.status, existing.status),
          ),
        )
        .returning({ id: maintenanceRequests.id });

      if (!cancelled) throw staleRequestVersion(existing.version);

      await recordEvent(tx, scope, requestId, 'status_changed', {
        from: existing.status,
        to: 'cancelled',
        reason: input.reason,
        ...(input.note !== undefined ? { note: input.note } : {}),
      });

      // A cancelled request stops being work. The clock is not completed — nobody
      // finished it — but a paused one is restarted so the row does not sit in a
      // pause forever, and the scanner sees a finished instance either way.
      await applyRequestStatus(tx, scope.tenantId, requestId, 'cancelled', new Date());

      return loadDetail(tx, scope, requestId);
    });

    this.realtime?.publish({
      type: 'request.updated',
      tenantId: scope.tenantId,
      requestId: detail.request.id,
      requesterMemberId: detail.request.requesterMemberId,
      status: detail.request.status,
    });

    await this.dashboardCache?.touch(scope.tenantId);

    return detail;
  }

  /**
   * Reopens a closed request inside the 7-day window (edgeCases Q43).
   *
   * The window is measured from `closed_at`, not from `updated_at`: a reminder
   * email or a cancelled work order must not silently extend the requester's
   * chance to reopen, and the outcome depends only on when it was closed.
   */
  async reopen(
    scope: TenantScope,
    requestId: string,
    input: ReopenRequestRequest,
  ): Promise<RequestDetailResponse> {
    const detail = await withTenant(this.db, scope.tenantId, async (tx) => {
      const existing = await loadVisibleRequest(tx, scope, requestId);

      if (existing.status !== 'closed') {
        throw new AppError('ILLEGAL_TRANSITION', 409, 'لا يمكن إعادة فتح طلب غير مغلق.', [
          { path: 'status', message: `a ${existing.status} request cannot be reopened` },
        ]);
      }

      const closedAt = existing.closedAt;
      const deadline =
        closedAt === null ? null : new Date(closedAt.getTime() + REOPEN_WINDOW_DAYS * 86_400_000);

      if (deadline === null || deadline.getTime() < Date.now()) {
        throw new AppError('REOPEN_WINDOW_EXPIRED', 409, 'انتهت مهلة إعادة الفتح (٧ أيام).', [
          { path: 'status', message: `the ${REOPEN_WINDOW_DAYS}-day reopen window has passed` },
        ]);
      }

      assertTransition('closed', 'in_progress', actorOf(scope), { reason: input.reason });

      const [reopened] = await tx
        .update(maintenanceRequests)
        .set({
          status: 'in_progress',
          closedAt: null,
          resolvedAt: null,
          reopenCount: existing.reopenCount + 1,
          version: existing.version + 1,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(maintenanceRequests.tenantId, scope.tenantId),
            eq(maintenanceRequests.id, requestId),
            eq(maintenanceRequests.status, 'closed'),
          ),
        )
        .returning({ id: maintenanceRequests.id });

      if (!reopened) throw staleRequestVersion(existing.version);

      await recordEvent(tx, scope, requestId, 'status_changed', {
        from: 'closed',
        to: 'in_progress',
        reason: input.reason,
        reopenCount: existing.reopenCount + 1,
      });

      // A new resolution promise, and the settled response result left alone (Q64).
      await restartClockForReopen(tx, scope.tenantId, requestId, new Date());

      return loadDetail(tx, scope, requestId);
    });

    this.realtime?.publish({
      type: 'request.updated',
      tenantId: scope.tenantId,
      requestId: detail.request.id,
      requesterMemberId: detail.request.requesterMemberId,
      status: detail.request.status,
    });

    await this.dashboardCache?.touch(scope.tenantId);

    return detail;
  }

  /** Links two requests as the same problem (edgeCases Q38). */
  async addRelated(
    scope: TenantScope,
    requestId: string,
    input: RelatedRequestRequest,
  ): Promise<RequestDetailResponse> {
    return withTenant(this.db, scope.tenantId, async (tx) => {
      const source = await loadVisibleRequest(tx, scope, requestId);
      assertCanWriteRequest(scope, source);

      if (input.relatedRequestId === requestId) {
        throw new AppError('VALIDATION_ERROR', 400, 'لا يمكن ربط الطلب بنفسه.', [
          { path: 'relatedRequestId', message: 'a request cannot be related to itself' },
        ]);
      }
      await loadVisibleRequest(tx, scope, input.relatedRequestId);

      const [linked] = await tx
        .insert(relatedRequests)
        .values({
          tenantId: scope.tenantId,
          requestId,
          relatedRequestId: input.relatedRequestId,
        })
        .onConflictDoNothing()
        .returning({ requestId: relatedRequests.requestId });

      // Re-posting an existing link is a no-op, so it must not append a second
      // "related" entry: a timeline that repeats a write which did not happen is
      // worse than a silent success.
      if (linked) {
        await recordEvent(tx, scope, requestId, 'related', {
          relatedRequestId: input.relatedRequestId,
        });
      }

      return loadDetail(tx, scope, requestId);
    });
  }
}

// -----------------------------------------------------------------------------
// Row loading
// -----------------------------------------------------------------------------

/**
 * The requester's row, or `404`.
 *
 * Also the visibility check: a caller without `request.view_all` may only load
 * their own requests, and somebody else's id answers `404` — an id must not become
 * an existence oracle across residents (edge Q23's reasoning, applied to
 * requests).
 */
/**
 * Write authority is not read visibility. `isStaff` (request.view_all or
 * workorder.update_status) lets a technician see any tenant request, but editing
 * its title, priority, category or links is triage — the requester's own row or
 * a dispatcher's `request.assign`. Deriving one from the other let the default
 * technician role rewrite any resident's request.
 */
function assertCanWriteRequest(scope: TenantScope, request: { requesterMemberId: string }): void {
  if (request.requesterMemberId === scope.membershipId) return;
  if (scope.permissions.has('request.assign')) return;

  throw new AppError(
    'FORBIDDEN',
    403,
    'لا يمكنك تعديل طلب لا تملكه أو توجيهه. تحتاج صلاحية إسناد الطلبات.',
  );
}

async function loadVisibleRequest(tx: Transaction, scope: TenantScope, requestId: string) {
  const [row] = await tx
    .select(requestSelection)
    .from(maintenanceRequests)
    .innerJoin(
      organizationMembers,
      and(
        eq(organizationMembers.id, maintenanceRequests.requesterMemberId),
        eq(organizationMembers.tenantId, maintenanceRequests.tenantId),
      ),
    )
    .innerJoin(users, eq(users.id, organizationMembers.userId))
    .where(
      and(
        eq(maintenanceRequests.tenantId, scope.tenantId),
        eq(maintenanceRequests.id, requestId),
        isNull(maintenanceRequests.deletedAt),
        // The same predicate the comments, the timeline and the attachment list use
        // (`isStaff`). Before this, a technician could read a request's timeline and
        // attach a photo to it but got `404` for the request itself once they opened
        // it — visible in one pane, invisible in the next. The list scope still
        // requires `request.view_all`: "the whole queue" and "this request I hold a
        // link to" are different questions.
        ...(isStaff(scope.permissions)
          ? []
          : [eq(maintenanceRequests.requesterMemberId, scope.membershipId)]),
      ),
    );

  if (!row) throw notFound('الطلب غير موجود.');
  return row;
}

async function loadDetail(
  tx: Transaction,
  scope: TenantScope,
  requestId: string,
): Promise<RequestDetailResponse> {
  const row = await loadVisibleRequest(tx, scope, requestId);

  // A link is stored once, so both directions are read here: from the request's
  // side and from the related request's side.
  const relatedRows = await tx
    .select(requestSelection)
    .from(relatedRequests)
    .innerJoin(
      maintenanceRequests,
      and(
        eq(maintenanceRequests.tenantId, relatedRequests.tenantId),
        or(
          and(
            eq(relatedRequests.requestId, requestId),
            eq(maintenanceRequests.id, relatedRequests.relatedRequestId),
          ),
          and(
            eq(relatedRequests.relatedRequestId, requestId),
            eq(maintenanceRequests.id, relatedRequests.requestId),
          ),
        ),
      ),
    )
    .innerJoin(
      organizationMembers,
      and(
        eq(organizationMembers.id, maintenanceRequests.requesterMemberId),
        eq(organizationMembers.tenantId, maintenanceRequests.tenantId),
      ),
    )
    .innerJoin(users, eq(users.id, organizationMembers.userId))
    .orderBy(asc(maintenanceRequests.createdAt));

  // The badge travels with the detail so opening a request costs one round trip.
  // `null` means this request has no clock — a tenant with no SLA policy. It sits on
  // the request itself rather than beside it, so the detail and the list carry the
  // same shape and one component renders both.
  const sla = await badgeFor(tx, scope.tenantId, requestId, new Date());

  return {
    request: { ...mapRequest(row, sla), description: row.description },
    // Related rows get no badge: resolving them would add a query to every detail
    // open for a corner of the page that does not show one.
    related: relatedRows.map((relatedRow) => mapRequest(relatedRow)),
  };
}

async function requireProperty(tx: Transaction, tenantId: string, propertyId: string) {
  const [row] = await tx
    .select({ id: properties.id })
    .from(properties)
    .where(and(eq(properties.tenantId, tenantId), eq(properties.id, propertyId)));
  if (!row) throw notFound('العقار غير موجود.');
}

/**
 * Loads a member of *this* tenant who can be named as a requester (edgeCases Q33).
 *
 * `404` rather than `400`: asking whether a membership id exists in a tenant you
 * are not in must not answer differently from asking about one that does not
 * exist at all, or the route becomes a way to enumerate other tenants' people.
 * A suspended membership is refused — the person cannot be the requester of a new
 * request, and the message says which state they are in.
 */
async function requireMemberOfTenant(tx: Transaction, tenantId: string, memberId: string) {
  const [row] = await tx
    .select({ id: organizationMembers.id, status: organizationMembers.status })
    .from(organizationMembers)
    .where(and(eq(organizationMembers.tenantId, tenantId), eq(organizationMembers.id, memberId)));

  if (!row) throw notFound('العضو غير موجود.');
  if (row.status !== 'active') {
    throw new AppError('MEMBERSHIP_PENDING', 409, 'لا يمكن إسناد طلب إلى عضو غير نشط.', [
      { path: 'requesterMemberId', message: `member status is ${row.status}` },
    ]);
  }
}

async function requireUnitOfProperty(
  tx: Transaction,
  tenantId: string,
  unitId: string,
  propertyId: string,
) {
  const [row] = await tx
    .select({ id: units.id })
    .from(units)
    .innerJoin(buildings, and(eq(buildings.id, units.buildingId), eq(buildings.tenantId, tenantId)))
    .where(
      and(eq(units.tenantId, tenantId), eq(units.id, unitId), eq(buildings.propertyId, propertyId)),
    );

  if (!row) throw notFound('الوحدة غير موجودة في هذا العقار.');
}

/** Loads a live category and returns its default priority (R4). */
async function requireCategory(tx: Transaction, tenantId: string, categoryId: string) {
  const rows = await tx
    .select({
      id: maintenanceCategories.id,
      parentId: maintenanceCategories.parentId,
      isDisabled: maintenanceCategories.isDisabled,
      defaultPriority: maintenanceCategories.defaultPriority,
    })
    .from(maintenanceCategories)
    .where(
      and(eq(maintenanceCategories.tenantId, tenantId), isNull(maintenanceCategories.deletedAt)),
    );

  const byId = new Map(rows.map((row) => [row.id, row]));
  const row = byId.get(categoryId);
  if (!row) throw notFound('التصنيف غير موجود.');

  // A disabled category is not offered by the picker, and disabling a parent
  // hides its whole subtree. The server must enforce the same rule or a caller
  // can file against a hidden id and inherit its default priority/SLA.
  const seen = new Set<string>();
  let current: (typeof rows)[number] | undefined = row;
  while (current !== undefined && !seen.has(current.id)) {
    if (current.isDisabled) {
      throw new AppError('VALIDATION_ERROR', 400, 'هذا التصنيف معطّل ولا يمكن اختياره.', [
        { path: 'categoryId', message: 'the category or an ancestor is disabled' },
      ]);
    }
    seen.add(current.id);
    current = current.parentId === null ? undefined : byId.get(current.parentId);
  }

  return { id: row.id, defaultPriority: row.defaultPriority };
}

async function requireAssetOfProperty(
  tx: Transaction,
  tenantId: string,
  assetId: string,
  propertyId: string,
) {
  const [row] = await tx
    .select({ id: assets.id })
    .from(assets)
    .where(
      and(
        eq(assets.tenantId, tenantId),
        eq(assets.id, assetId),
        eq(assets.propertyId, propertyId),
        isNull(assets.deletedAt),
      ),
    );

  if (!row) throw notFound('الأصل غير موجود في هذا العقار.');
}

// -----------------------------------------------------------------------------
// Mapping and scope helpers
// -----------------------------------------------------------------------------

/**
 * The request body every response shares.
 *
 * `sla` is a parameter rather than a lookup inside: the list resolves a whole page of
 * badges in one query and the detail resolves one, so a `mapRequest` that queried for
 * itself would turn both call sites into N+1.
 *
 * Omitted means "not resolved", which is exactly true of the `related` list on a
 * detail page — those rows have no badge fetched, and saying `null` there would claim
 * they have no policy.
 */
function mapRequest(row: RequestRow, sla?: RequestSlaBadge | null): RequestSummary {
  return {
    id: row.id,
    code: row.code,
    title: row.title,
    status: row.status as RequestSummary['status'],
    priority: row.priority as RequestSummary['priority'],
    source: row.source as RequestSummary['source'],
    isEmergency: row.isEmergency,
    propertyId: row.propertyId,
    unitId: row.unitId,
    categoryId: row.categoryId,
    assetId: row.assetId,
    requesterMemberId: row.requesterMemberId,
    requesterName: row.requesterName,
    version: row.version,
    reopenCount: row.reopenCount,
    closedAt: row.closedAt?.toISOString() ?? null,
    cancelledReason: row.cancelledReason,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    ...(sla !== undefined ? { sla } : {}),
  };
}

/** Whether this caller may see the whole tenant's queue. */
function canSeeEverything(permissions: ReadonlySet<PermissionKey>): boolean {
  return permissions.has('request.view_all');
}

/**
 * The one `409` a losing writer gets.
 *
 * Shared so the message and the field path cannot drift between the four places
 * that write a request: a client retries on the code, and a different sentence per
 * route is how a UI ends up with four translations of one error.
 */
function staleRequestVersion(expected: number): AppError {
  return new AppError('STALE_VERSION', 409, 'تم تعديل الطلب من مستخدم آخر. أعد التحميل.', [
    {
      path: 'version',
      message: `expected version ${expected}; the request changed after it was read`,
    },
  ]);
}

/**
 * Maps a permission set to the actor the status machine knows.
 *
 * Coarse on purpose: the machine answers "does this move exist for this kind of
 * person", while the permission guard answers "may this person act at all". A
 * tenant admin who can assign work is a manager here even if their role is called
 * something else.
 */
function actorOf(scope: TenantScope): RequestActor {
  if (scope.permissions.has('request.assign') || canSeeEverything(scope.permissions)) {
    return 'manager';
  }
  if (scope.permissions.has('workorder.update_status')) return 'technician';
  return 'requester';
}
