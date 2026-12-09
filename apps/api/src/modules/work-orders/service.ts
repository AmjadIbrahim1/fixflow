import {
  activityEvents,
  maintenanceRequests,
  memberRoles,
  organizationMembers,
  organizations,
  rolePermissions,
  roles,
  users,
  withTenant,
  workLogs,
  workOrderAssignments,
  workOrders,
  workOrderTasks,
} from '@fixflow/db';
import {
  AppError,
  aggregateRequestStatus,
  evaluatePermissions,
  readOrganizationSettings,
  type PermissionGrant,
  type PermissionKey,
  type RoleGrants,
  type WorkOrderStatus,
} from '@fixflow/shared';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';

import { DEFAULT_PAGE_SIZE, decodeCursor, paginate } from '../../lib/cursor.js';
import { notFound } from '../../lib/tenant-rows.js';
import { recordEvent } from '../maintenance/activity.js';
import { announceNotifications, notify, notifyStatusChange } from '../notifications/producer.js';
import { applyRequestStatus, badgeFor, badgesFor } from '../sla/service.js';

import { pickAutoAssignee, type AutoAssignCandidate } from './auto-assign.js';

import type { TenantCache } from '../../lib/tenant-cache.js';
import type { TenantScope } from '../../lib/tenant-scope.js';
import type { RealtimeEmitter } from '../../realtime/emitter.js';
import type { NotificationRef, NotificationScheduler } from '../notifications/producer.js';
import type {
  AssignWorkOrderRequest,
  CreateWorkLogRequest,
  CreateWorkOrderRequest,
  CreateWorkOrderTaskRequest,
  UnassignWorkOrderRequest,
  UpdateWorkOrderRequest,
  UpdateWorkOrderTaskRequest,
  WorkOrderAssignment,
  WorkLog,
  WorkOrderDetail,
  WorkOrderDetailResponse,
  WorkOrderListQuery,
  WorkOrderListResponse,
  WorkOrderStatusRequest,
  WorkOrderSummary,
  WorkOrderTask,
} from '@fixflow/contracts';
import type { CreatedNotification, Database, Transaction } from '@fixflow/db';
import type { SQL } from 'drizzle-orm';

/** Live orders occupy a technician's capacity; settled ones do not. */
const OPEN_STATUSES: WorkOrderStatus[] = ['assigned', 'in_progress', 'waiting_parts'];

/** Requests that cannot receive new work orders. */
const FROZEN_REQUEST_STATUSES: ReadonlySet<string> = new Set([
  'resolved',
  'closed',
  'rejected',
  'cancelled',
]);

/**
 * The work-order lifecycle, as the four edges the product uses.
 *
 * `completed` and `cancelled` are terminal: reopening finished work is a new
 * order, which keeps the time log and the completion timestamp honest. Moving
 * *back* from `waiting_parts` is the one loop, because a part arriving is the
 * normal way a pause ends.
 */
const WORK_ORDER_TRANSITIONS: Record<WorkOrderStatus, readonly WorkOrderStatus[]> = {
  assigned: ['in_progress', 'cancelled'],
  in_progress: ['waiting_parts', 'completed', 'cancelled'],
  waiting_parts: ['in_progress', 'completed', 'cancelled'],
  completed: [],
  cancelled: [],
};

const orderSelection = {
  id: workOrders.id,
  requestId: workOrders.requestId,
  requestCode: maintenanceRequests.code,
  requestTitle: maintenanceRequests.title,
  requestPriority: maintenanceRequests.priority,
  title: workOrders.title,
  status: workOrders.status,
  scheduledAt: workOrders.scheduledAt,
  startedAt: workOrders.startedAt,
  completedAt: workOrders.completedAt,
  version: workOrders.version,
  createdAt: workOrders.createdAt,
  updatedAt: workOrders.updatedAt,
  assignmentCount: sql<number>`(
    select count(*)::int from work_order_assignments a
    where a.tenant_id = ${workOrders.tenantId}
      and a.work_order_id = ${workOrders.id}
      and a.unassigned_at is null
  )`,
  taskCount: sql<number>`(
    select count(*)::int from work_order_tasks t
    where t.tenant_id = ${workOrders.tenantId} and t.work_order_id = ${workOrders.id}
  )`,
  tasksDone: sql<number>`(
    select count(*)::int from work_order_tasks t
    where t.tenant_id = ${workOrders.tenantId} and t.work_order_id = ${workOrders.id} and t.done
  )`,
};

interface OrderRow {
  id: string;
  requestId: string;
  requestCode: string;
  requestTitle: string;
  requestPriority: string;
  title: string;
  status: string;
  scheduledAt: Date | null;
  startedAt: Date | null;
  completedAt: Date | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  assignmentCount: number;
  taskCount: number;
  tasksDone: number;
}

/**
 * Work orders (P6-T3): the second half of the vertical slice.
 *
 * Four rules shape the module:
 *
 *  1. **The request's status is derived, never written by a client.** Every
 *     mutation ends by re-aggregating the live orders (P6-T2) and writes the
 *     parent only when the derived value actually changed, so "no change" is
 *     expressible and the timeline does not grow noise.
 *  2. **Working an order is not the same as dispatching it.** A caller without
 *     `request.assign` sees only orders they are assigned to, and an unassigned
 *     order answers `404` rather than `403` — an id must not become an existence
 *     oracle (edge Q23).
 *  3. **The capacity cap is a warning policy with one explicit escape.** Over the
 *     cap answers `409 CAPACITY_EXCEEDED`; a manager who means it sends
 *     `overrideCapacity: true`. Availability is a warning, not a block (edge
 *     Q50), because leave changes faster than a dispatch board does.
 *  4. **Every write leaves a work-order event and, when the request moves, a
 *     request event.** The timeline is append-only and readable by the requester.
 *
 * SLA response recording (edge Q59) is deliberately absent: the SLA engine is
 * P7, and a timestamp without an instance to attach it to would be a column
 * pretending to be a feature.
 */
export interface WorkOrderServiceOptions {
  db: Database;
  /** Queues the batched notification email (P8-T3). Optional for unit tests. */
  notifications?: NotificationScheduler;
  /** Publishes realtime hints after commit (P8-T4). Optional for unit tests. */
  realtime?: RealtimeEmitter;
  /** Invalidates the tenant's cached dashboard (P9-T1). Optional for unit tests. */
  dashboardCache?: TenantCache;
  /** Reports a post-commit queue failure without failing the mutation. */
  onBackgroundError?: (error: unknown, context: string) => void;
}

export class WorkOrderService {
  private readonly db: Database;
  private readonly notifications: NotificationScheduler | undefined;
  private readonly realtime: RealtimeEmitter | undefined;
  private readonly dashboardCache: TenantCache | undefined;
  private readonly onBackgroundError: ((error: unknown, context: string) => void) | undefined;

  constructor(options: WorkOrderServiceOptions) {
    this.db = options.db;
    this.notifications = options.notifications;
    this.realtime = options.realtime;
    this.dashboardCache = options.dashboardCache;
    this.onBackgroundError = options.onBackgroundError;
  }

  async create(
    scope: TenantScope,
    requestId: string,
    input: CreateWorkOrderRequest,
  ): Promise<WorkOrderDetailResponse> {
    requireDispatcher(scope);

    const created: CreatedNotification[] = [];

    const detail = await withTenant(this.db, scope.tenantId, async (tx) => {
      const request = await requireOpenRequest(tx, scope.tenantId, requestId);

      const [order] = await tx
        .insert(workOrders)
        .values({
          tenantId: scope.tenantId,
          requestId,
          title: input.title,
          ...(input.scheduledAt !== undefined ? { scheduledAt: new Date(input.scheduledAt) } : {}),
        })
        .returning({ id: workOrders.id });

      if (!order) throw new Error('createWorkOrder: insert returned no row');

      if (input.tasks !== undefined && input.tasks.length > 0) {
        await tx.insert(workOrderTasks).values(
          input.tasks.map((label, position) => ({
            tenantId: scope.tenantId,
            workOrderId: order.id,
            position,
            label,
          })),
        );
      }

      await recordEvent(tx, scope, request.id, 'work_order_created', {
        workOrderId: order.id,
        title: input.title,
        taskCount: input.tasks?.length ?? 0,
      });

      // An org may ask new orders to be staffed immediately (P6-T4). Best-effort:
      // no candidate is a valid outcome that leaves the order in the queue.
      if (await autoAssignEnabled(tx, scope.tenantId)) {
        const auto = await autoAssignInTx(tx, scope, order.id, requestId);
        created.push(...auto.created);
      }

      return loadDetail(tx, scope, order.id);
    });

    await announceNotifications({
      created,
      tenantId: scope.tenantId,
      requestId,
      notifications: this.notifications,
      realtime: this.realtime,
      onBackgroundError: this.onBackgroundError,
    });

    await this.dashboardCache?.touch(scope.tenantId);

    return detail;
  }

  async list(scope: TenantScope, query: WorkOrderListQuery): Promise<WorkOrderListResponse> {
    const limit = query.limit ?? DEFAULT_PAGE_SIZE;
    const cursor = query.cursor === undefined ? null : decodeCursor(query.cursor);
    const dispatcher = canDispatch(scope.permissions);

    if (query.unassigned === true && !dispatcher) {
      throw new AppError('FORBIDDEN', 403, 'لا تملك الصلاحية اللازمة لهذا الإجراء.');
    }

    const filters: SQL[] = [isNull(workOrders.deletedAt)];

    if (query.status !== undefined) filters.push(eq(workOrders.status, query.status));
    if (query.requestId !== undefined) filters.push(eq(workOrders.requestId, query.requestId));

    // The dispatcher sees the board; everybody else sees their own queue. `mine`
    // only ever narrows, so a technician cannot widen their view with a flag.
    if (query.mine === true || !dispatcher) {
      filters.push(
        sql`exists (
          select 1 from work_order_assignments a
          where a.tenant_id = ${workOrders.tenantId}
            and a.work_order_id = ${workOrders.id}
            and a.member_id = ${scope.membershipId}
            and a.unassigned_at is null
        )`,
      );
    }
    if (query.unassigned === true) {
      filters.push(
        sql`not exists (
          select 1 from work_order_assignments a
          where a.tenant_id = ${workOrders.tenantId}
            and a.work_order_id = ${workOrders.id}
            and a.unassigned_at is null
        )`,
      );
    }
    if (cursor !== null) {
      filters.push(
        sql`(${workOrders.createdAt}, ${workOrders.id}) < (${new Date(cursor.t)}, ${cursor.i}::uuid)`,
      );
    }

    return withTenant(this.db, scope.tenantId, async (tx) => {
      const rows = await tx
        .select(orderSelection)
        .from(workOrders)
        .innerJoin(
          maintenanceRequests,
          and(
            eq(maintenanceRequests.id, workOrders.requestId),
            eq(maintenanceRequests.tenantId, workOrders.tenantId),
          ),
        )
        .where(and(eq(workOrders.tenantId, scope.tenantId), ...filters))
        .orderBy(desc(workOrders.createdAt), desc(workOrders.id))
        .limit(limit + 1);

      /**
       * The parent request's service level, resolved for the whole page at once.
       *
       * A technician's list is prioritised by urgency, and the honest urgency is the
       * request's promise — a job scheduled for tomorrow whose request is already
       * late should not look calm. `badgesFor` is keyed on request ids, so this is
       * one query per page, not one per card.
       *
       * Slice to the page first: `paginate` reads the extra row only to decide
       * whether another page exists.
       */
      const page = rows.slice(0, limit);
      const badges = await badgesFor(
        tx,
        scope.tenantId,
        page.map((row) => row.requestId),
        new Date(),
      );

      return paginate(rows, limit, (row) => mapOrder(row, badges.get(row.requestId) ?? null));
    });
  }

  /** The caller's own queue — the screen a technician opens first. */
  async listMine(
    scope: TenantScope,
    query: Omit<WorkOrderListQuery, 'mine'>,
  ): Promise<WorkOrderListResponse> {
    return this.list(scope, { ...query, mine: true });
  }

  async get(scope: TenantScope, workOrderId: string): Promise<WorkOrderDetailResponse> {
    return withTenant(this.db, scope.tenantId, (tx) => loadDetail(tx, scope, workOrderId));
  }

  async update(
    scope: TenantScope,
    workOrderId: string,
    input: UpdateWorkOrderRequest,
  ): Promise<WorkOrderDetailResponse> {
    requireDispatcher(scope);

    return withTenant(this.db, scope.tenantId, async (tx) => {
      const existing = await loadVisibleOrder(tx, scope, workOrderId);

      if (input.version !== existing.version) {
        throw new AppError('STALE_VERSION', 409, 'تم تعديل أمر العمل من مستخدم آخر. أعد التحميل.', [
          {
            path: 'version',
            message: `expected ${existing.version}, received ${input.version}`,
          },
        ]);
      }
      if (existing.status === 'completed' || existing.status === 'cancelled') {
        throw new AppError('ILLEGAL_TRANSITION', 409, 'لا يمكن تعديل أمر عمل منته.', [
          { path: 'status', message: `a ${existing.status} work order cannot be edited` },
        ]);
      }

      const [written] = await tx
        .update(workOrders)
        .set({
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.scheduledAt !== undefined
            ? { scheduledAt: input.scheduledAt === null ? null : new Date(input.scheduledAt) }
            : {}),
          version: existing.version + 1,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(workOrders.tenantId, scope.tenantId),
            eq(workOrders.id, workOrderId),
            eq(workOrders.version, existing.version),
          ),
        )
        .returning({ id: workOrders.id });

      if (!written) {
        throw new AppError('STALE_VERSION', 409, 'تم تعديل أمر العمل من مستخدم آخر. أعد التحميل.', [
          {
            path: 'version',
            message: `expected version ${existing.version}; it changed after it was read`,
          },
        ]);
      }

      await recordEvent(tx, scope, existing.requestId, 'work_order_updated', {
        workOrderId,
        changes: {
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.scheduledAt !== undefined ? { scheduledAt: input.scheduledAt } : {}),
        },
      });

      return loadDetail(tx, scope, workOrderId);
    });
  }

  async assign(
    scope: TenantScope,
    workOrderId: string,
    input: AssignWorkOrderRequest,
  ): Promise<{ workOrder: WorkOrderDetail; warnings: string[] }> {
    requireDispatcher(scope);

    // Tracked in an object: TypeScript does not follow assignments made inside the
    // transaction closure, so plain `let`s would be narrowed to their initial null
    // at the publish site.
    const outcome: {
      notified: NotificationRef | null;
      assigned: { memberId: string; role: string } | null;
      requesterMemberId: string | null;
      created: CreatedNotification[];
    } = { notified: null, assigned: null, requesterMemberId: null, created: [] };

    const result = await withTenant(this.db, scope.tenantId, async (tx) => {
      const existing = await loadVisibleOrder(tx, scope, workOrderId);
      outcome.requesterMemberId = await requestRequester(tx, scope.tenantId, existing.requestId);

      if (existing.status === 'completed' || existing.status === 'cancelled') {
        throw new AppError('ILLEGAL_TRANSITION', 409, 'لا يمكن إسناد أمر عمل منته.', [
          { path: 'status', message: `a ${existing.status} work order cannot be assigned` },
        ]);
      }

      const member = await requireAssignableMember(tx, scope.tenantId, input.memberId);
      const warnings: string[] = [];
      if (member.availability === 'unavailable') {
        warnings.push('TECHNICIAN_UNAVAILABLE');
      }

      if (input.overrideCapacity !== true) {
        const cap = await maxOpenWorkOrders(tx, scope.tenantId);
        const open = await openWorkOrderCount(tx, scope.tenantId, input.memberId, workOrderId);
        if (open >= cap) {
          throw new AppError(
            'CAPACITY_EXCEEDED',
            409,
            'تجاوز الفني الحد الأقصى لأوامر العمل المفتوحة.',
            [
              {
                path: 'memberId',
                message: `member already has ${open} open work orders (cap ${cap})`,
              },
            ],
          );
        }
      }

      const inserted = await tx
        .insert(workOrderAssignments)
        .values({
          tenantId: scope.tenantId,
          workOrderId,
          memberId: input.memberId,
          role: input.role,
        })
        .onConflictDoNothing()
        .returning({ id: workOrderAssignments.id });

      if (inserted.length > 0) {
        outcome.assigned = { memberId: input.memberId, role: input.role };

        await recordEvent(tx, scope, existing.requestId, 'work_order_assigned', {
          workOrderId,
          memberId: input.memberId,
          role: input.role,
        });

        // The technician learns they have been given work without refreshing a
        // page. Versioned by the assignee, so re-assigning the same person is the
        // same event and does not notify twice.
        if (input.memberId !== scope.membershipId) {
          outcome.notified = await notify(tx, {
            tenantId: scope.tenantId,
            recipientMemberId: input.memberId,
            type: 'work_order_assigned',
            requestId: existing.requestId,
            payload: { requestId: existing.requestId, workOrderId, role: input.role },
            entityId: workOrderId,
            version: input.memberId,
          });
        }
      }

      // A first assignment moves the request from triage to `assigned` (P6-T2),
      // and that derived move tells the requester just like a manual one.
      outcome.created = await syncRequestStatus(tx, scope, existing.requestId, workOrderId);

      return { workOrder: (await loadDetail(tx, scope, workOrderId)).workOrder, warnings };
    });

    if (outcome.notified !== null) outcome.created.push(outcome.notified);

    await announceNotifications({
      created: outcome.created,
      tenantId: scope.tenantId,
      requestId: result.workOrder.requestId,
      notifications: this.notifications,
      realtime: this.realtime,
      onBackgroundError: this.onBackgroundError,
    });

    if (outcome.assigned !== null) {
      const { assigned } = outcome;
      this.realtime?.publish({
        type: 'workorder.assigned',
        tenantId: scope.tenantId,
        requestId: result.workOrder.requestId,
        workOrderId: result.workOrder.id,
        memberId: assigned.memberId,
        role: assigned.role,
      });
    }

    // Assignment changes the unassigned count and the technician's load.
    await this.dashboardCache?.touch(scope.tenantId);

    return result;
  }

  async unassign(
    scope: TenantScope,
    workOrderId: string,
    input: UnassignWorkOrderRequest,
  ): Promise<WorkOrderDetailResponse> {
    requireDispatcher(scope);

    const detail = await withTenant(this.db, scope.tenantId, async (tx) => {
      const existing = await loadVisibleOrder(tx, scope, workOrderId);

      const removed = await tx
        .update(workOrderAssignments)
        .set({ unassignedAt: new Date() })
        .where(
          and(
            eq(workOrderAssignments.tenantId, scope.tenantId),
            eq(workOrderAssignments.workOrderId, workOrderId),
            eq(workOrderAssignments.memberId, input.memberId),
            isNull(workOrderAssignments.unassignedAt),
          ),
        )
        .returning({ id: workOrderAssignments.id });

      if (removed.length === 0) throw notFound('الإسناد غير موجود.');

      await recordEvent(tx, scope, existing.requestId, 'work_order_unassigned', {
        workOrderId,
        memberId: input.memberId,
      });

      return loadDetail(tx, scope, workOrderId);
    });

    // Unassigning changes the unassigned count and that technician's load.
    await this.dashboardCache?.touch(scope.tenantId);

    return detail;
  }

  /**
   * Staffs the order with the best eligible technician (P6-T4).
   *
   * `assignedTo: null` is a successful answer: it means nobody was eligible, the
   * order stays in the unassigned queue, and an event records the attempt so P8's
   * notifications can tell a dispatcher rather than leaving the order silent.
   */
  async autoAssign(
    scope: TenantScope,
    workOrderId: string,
  ): Promise<{ workOrder: WorkOrderDetail; assignedTo: string | null }> {
    requireDispatcher(scope);

    const outcome: { created: CreatedNotification[] } = { created: [] };

    const result = await withTenant(this.db, scope.tenantId, async (tx) => {
      const existing = await loadVisibleOrder(tx, scope, workOrderId);

      if (existing.status === 'completed' || existing.status === 'cancelled') {
        throw new AppError('ILLEGAL_TRANSITION', 409, 'لا يمكن إسناد أمر عمل منته.', [
          { path: 'status', message: `a ${existing.status} work order cannot be assigned` },
        ]);
      }

      const auto = await autoAssignInTx(tx, scope, workOrderId, existing.requestId);
      outcome.created = auto.created;

      return {
        workOrder: (await loadDetail(tx, scope, workOrderId)).workOrder,
        assignedTo: auto.memberId,
      };
    });

    await announceNotifications({
      created: outcome.created,
      tenantId: scope.tenantId,
      requestId: result.workOrder.requestId,
      notifications: this.notifications,
      realtime: this.realtime,
      onBackgroundError: this.onBackgroundError,
    });

    await this.dashboardCache?.touch(scope.tenantId);

    return result;
  }

  async setStatus(
    scope: TenantScope,
    workOrderId: string,
    input: WorkOrderStatusRequest,
  ): Promise<WorkOrderDetailResponse> {
    // An object holder rather than a `let`: TypeScript does not track assignments
    // made inside the transaction closure, so a bare `let` would still be `null`
    // (and therefore `never`) at the publish site below.
    const outcome: { requesterMemberId: string | null; created: CreatedNotification[] } = {
      requesterMemberId: null,
      created: [],
    };

    const result = await withTenant(this.db, scope.tenantId, async (tx) => {
      const existing = await loadVisibleOrder(tx, scope, workOrderId);
      outcome.requesterMemberId = await requestRequester(tx, scope.tenantId, existing.requestId);
      const from = existing.status as WorkOrderStatus;
      const to = input.status;
      const dispatcher = canDispatch(scope.permissions);

      const allowed = WORK_ORDER_TRANSITIONS[from];
      if (!allowed.includes(to)) {
        throw new AppError(
          'ILLEGAL_TRANSITION',
          409,
          'لا يمكن تغيير حالة أمر العمل بهذه الطريقة.',
          [{ path: 'status', message: `transition ${from} → ${to} does not exist` }],
        );
      }

      if (to === 'cancelled' && !dispatcher) {
        throw new AppError('ILLEGAL_TRANSITION', 409, 'إلغاء أمر العمل من صلاحية المدير.', [
          { path: 'status', message: 'only a dispatcher may cancel a work order' },
        ]);
      }

      // A technician must be one of the live assignees; a dispatcher need not be.
      if (!dispatcher && existing.assignmentCount === 0) {
        throw notFound('أمر العمل غير موجود.');
      }

      const now = new Date();
      const startedAt =
        to === 'in_progress' && existing.startedAt === null ? now : existing.startedAt;

      // Conditioned on the status the transition was decided against. The contract
      // carries no version (a technician's phone should not have to track one to
      // press "start"), so the status itself is the optimistic token: a second
      // writer loses here instead of applying a transition to a state it never saw.
      const [written] = await tx
        .update(workOrders)
        .set({
          status: to,
          ...(startedAt !== null ? { startedAt } : {}),
          ...(to === 'completed' ? { completedAt: now } : { completedAt: null }),
          version: existing.version + 1,
          updatedAt: now,
        })
        .where(
          and(
            eq(workOrders.tenantId, scope.tenantId),
            eq(workOrders.id, workOrderId),
            eq(workOrders.status, from),
          ),
        )
        .returning({ id: workOrders.id });

      if (!written) {
        throw new AppError('STALE_VERSION', 409, 'تم تغيير أمر العمل من مستخدم آخر. أعد التحميل.', [
          { path: 'status', message: `expected status ${from}; it changed after it was read` },
        ]);
      }

      // Starting the job is a response; assignment alone is not (edge Q59).
      if (to === 'in_progress') {
        await tx
          .update(workOrderAssignments)
          .set({ respondedAt: now })
          .where(
            and(
              eq(workOrderAssignments.tenantId, scope.tenantId),
              eq(workOrderAssignments.workOrderId, workOrderId),
              eq(workOrderAssignments.memberId, scope.membershipId),
              isNull(workOrderAssignments.unassignedAt),
            ),
          );
      }

      await recordEvent(tx, scope, existing.requestId, 'work_order_status_changed', {
        workOrderId,
        from,
        to,
        ...(input.note !== undefined ? { note: input.note } : {}),
      });

      outcome.created = await syncRequestStatus(tx, scope, existing.requestId, workOrderId);

      return loadDetail(tx, scope, workOrderId);
    });

    await announceNotifications({
      created: outcome.created,
      tenantId: scope.tenantId,
      requestId: result.workOrder.requestId,
      notifications: this.notifications,
      realtime: this.realtime,
      onBackgroundError: this.onBackgroundError,
    });

    // After the commit: staff see the board move, the technician sees the order
    // they are working, and the requester sees their own request's promise move.
    // `null` can only mean the request row is gone, in which case there is no
    // audience to name and no request to point an event at.
    if (outcome.requesterMemberId !== null) {
      this.realtime?.publish({
        type: 'workorder.status_changed',
        tenantId: scope.tenantId,
        requestId: result.workOrder.requestId,
        workOrderId: result.workOrder.id,
        requesterMemberId: outcome.requesterMemberId,
        status: result.workOrder.status,
      });
    }

    // The order moved, and the parent's derived status may have moved with it.
    await this.dashboardCache?.touch(scope.tenantId);

    return result;
  }

  async addTask(
    scope: TenantScope,
    workOrderId: string,
    input: CreateWorkOrderTaskRequest,
  ): Promise<WorkOrderDetailResponse> {
    return withTenant(this.db, scope.tenantId, async (tx) => {
      const existing = await loadVisibleOrder(tx, scope, workOrderId);

      let position = input.position;
      if (position === undefined) {
        const [last] = await tx
          .select({ max: sql<number | null>`max(${workOrderTasks.position})` })
          .from(workOrderTasks)
          .where(
            and(
              eq(workOrderTasks.tenantId, scope.tenantId),
              eq(workOrderTasks.workOrderId, workOrderId),
            ),
          );
        position = (last?.max ?? -1) + 1;
      }

      await tx.insert(workOrderTasks).values({
        tenantId: scope.tenantId,
        workOrderId,
        position,
        label: input.label,
      });

      await recordEvent(tx, scope, existing.requestId, 'work_order_task_added', {
        workOrderId,
        label: input.label,
      });

      return loadDetail(tx, scope, workOrderId);
    });
  }

  async updateTask(
    scope: TenantScope,
    workOrderId: string,
    taskId: string,
    input: UpdateWorkOrderTaskRequest,
  ): Promise<WorkOrderDetailResponse> {
    return withTenant(this.db, scope.tenantId, async (tx) => {
      const existing = await loadVisibleOrder(tx, scope, workOrderId);
      assertOrderIsEditable(existing);

      const [task] = await tx
        .select({ id: workOrderTasks.id })
        .from(workOrderTasks)
        .where(
          and(
            eq(workOrderTasks.tenantId, scope.tenantId),
            eq(workOrderTasks.workOrderId, workOrderId),
            eq(workOrderTasks.id, taskId),
          ),
        );
      if (!task) throw notFound('بند القائمة غير موجود.');

      await tx
        .update(workOrderTasks)
        .set({
          ...(input.label !== undefined ? { label: input.label } : {}),
          ...(input.done !== undefined
            ? input.done
              ? { done: true, doneByMemberId: scope.membershipId, doneAt: new Date() }
              : { done: false, doneByMemberId: null, doneAt: null }
            : {}),
        })
        .where(eq(workOrderTasks.id, taskId));

      await recordEvent(tx, scope, existing.requestId, 'work_order_task_updated', {
        workOrderId,
        taskId,
        ...(input.done !== undefined ? { done: input.done } : {}),
      });

      return loadDetail(tx, scope, workOrderId);
    });
  }

  async addLog(
    scope: TenantScope,
    workOrderId: string,
    input: CreateWorkLogRequest,
  ): Promise<WorkOrderDetailResponse> {
    if (!scope.permissions.has('workorder.log')) {
      throw new AppError('FORBIDDEN', 403, 'لا تملك الصلاحية اللازمة لهذا الإجراء.');
    }

    return withTenant(this.db, scope.tenantId, async (tx) => {
      const existing = await loadVisibleOrder(tx, scope, workOrderId);
      assertOrderIsEditable(existing);

      await tx.insert(workLogs).values({
        tenantId: scope.tenantId,
        workOrderId,
        authorMemberId: scope.membershipId,
        minutes: input.minutes,
        ...(input.note !== undefined ? { note: input.note } : {}),
      });

      await recordEvent(tx, scope, existing.requestId, 'work_order_log_added', {
        workOrderId,
        minutes: input.minutes,
      });

      return loadDetail(tx, scope, workOrderId);
    });
  }
}

// -----------------------------------------------------------------------------
// Row loading
// -----------------------------------------------------------------------------

/**
 * A live order this caller may see, plus its request context.
 *
 * A dispatcher sees every order; anybody else must hold a live assignment. Both
 * refusals are `404`: a technician who guesses an id learns only that nothing is
 * there for them (edge Q23).
 */
async function loadVisibleOrder(
  tx: Transaction,
  scope: TenantScope,
  workOrderId: string,
): Promise<OrderRow> {
  const dispatcher = canDispatch(scope.permissions);

  const [row] = await tx
    .select(orderSelection)
    .from(workOrders)
    .innerJoin(
      maintenanceRequests,
      and(
        eq(maintenanceRequests.id, workOrders.requestId),
        eq(maintenanceRequests.tenantId, workOrders.tenantId),
      ),
    )
    .where(
      and(
        eq(workOrders.tenantId, scope.tenantId),
        eq(workOrders.id, workOrderId),
        isNull(workOrders.deletedAt),
        ...(dispatcher
          ? []
          : [
              sql`exists (
                select 1 from work_order_assignments a
                where a.tenant_id = ${workOrders.tenantId}
                  and a.work_order_id = ${workOrders.id}
                  and a.member_id = ${scope.membershipId}
                  and a.unassigned_at is null
              )`,
            ]),
      ),
    );

  if (!row) throw notFound('أمر العمل غير موجود.');
  return row;
}

async function loadDetail(
  tx: Transaction,
  scope: TenantScope,
  workOrderId: string,
): Promise<WorkOrderDetailResponse> {
  const row = await loadVisibleOrder(tx, scope, workOrderId);

  const [request] = await tx
    .select({
      id: maintenanceRequests.id,
      code: maintenanceRequests.code,
      title: maintenanceRequests.title,
      description: maintenanceRequests.description,
      status: maintenanceRequests.status,
      priority: maintenanceRequests.priority,
      propertyId: maintenanceRequests.propertyId,
      unitId: maintenanceRequests.unitId,
      version: maintenanceRequests.version,
      requesterName: users.name,
    })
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
        eq(maintenanceRequests.id, row.requestId),
      ),
    );

  if (!request) throw notFound('الطلب غير موجود.');

  // The detail is where the technician decides whether to start now or stop and
  // ask, so the promise belongs here too (P6-T5's "SLA slot", P7-T5's badge). One
  // request, so the singular read rather than the page-batched one.
  const sla = await badgeFor(tx, scope.tenantId, row.requestId, new Date());

  const assignmentRows = await tx
    .select({
      id: workOrderAssignments.id,
      memberId: workOrderAssignments.memberId,
      memberName: users.name,
      role: workOrderAssignments.role,
      assignedAt: workOrderAssignments.assignedAt,
      respondedAt: workOrderAssignments.respondedAt,
      unassignedAt: workOrderAssignments.unassignedAt,
    })
    .from(workOrderAssignments)
    .innerJoin(
      organizationMembers,
      and(
        eq(organizationMembers.id, workOrderAssignments.memberId),
        eq(organizationMembers.tenantId, workOrderAssignments.tenantId),
      ),
    )
    .innerJoin(users, eq(users.id, organizationMembers.userId))
    .where(
      and(
        eq(workOrderAssignments.tenantId, scope.tenantId),
        eq(workOrderAssignments.workOrderId, workOrderId),
        isNull(workOrderAssignments.unassignedAt),
      ),
    )
    .orderBy(asc(workOrderAssignments.assignedAt));

  const taskRows = await tx
    .select({
      id: workOrderTasks.id,
      position: workOrderTasks.position,
      label: workOrderTasks.label,
      done: workOrderTasks.done,
      doneByMemberId: workOrderTasks.doneByMemberId,
      doneAt: workOrderTasks.doneAt,
    })
    .from(workOrderTasks)
    .where(
      and(eq(workOrderTasks.tenantId, scope.tenantId), eq(workOrderTasks.workOrderId, workOrderId)),
    )
    .orderBy(asc(workOrderTasks.position));

  const logRows = await tx
    .select({
      id: workLogs.id,
      authorMemberId: workLogs.authorMemberId,
      authorName: users.name,
      minutes: workLogs.minutes,
      note: workLogs.note,
      createdAt: workLogs.createdAt,
    })
    .from(workLogs)
    .innerJoin(
      organizationMembers,
      and(
        eq(organizationMembers.id, workLogs.authorMemberId),
        eq(organizationMembers.tenantId, workLogs.tenantId),
      ),
    )
    .innerJoin(users, eq(users.id, organizationMembers.userId))
    .where(and(eq(workLogs.tenantId, scope.tenantId), eq(workLogs.workOrderId, workOrderId)))
    .orderBy(desc(workLogs.createdAt));

  return {
    workOrder: {
      ...mapOrder(row),
      assignments: assignmentRows.map((assignment): WorkOrderAssignment => ({
        id: assignment.id,
        memberId: assignment.memberId,
        memberName: assignment.memberName,
        role: assignment.role as WorkOrderAssignment['role'],
        assignedAt: assignment.assignedAt.toISOString(),
        respondedAt: assignment.respondedAt?.toISOString() ?? null,
        unassignedAt: assignment.unassignedAt?.toISOString() ?? null,
      })),
      tasks: taskRows.map((task): WorkOrderTask => ({
        id: task.id,
        position: task.position,
        label: task.label,
        done: task.done,
        doneByMemberId: task.doneByMemberId,
        doneAt: task.doneAt?.toISOString() ?? null,
      })),
      logs: logRows.map((log): WorkLog => ({
        id: log.id,
        authorMemberId: log.authorMemberId,
        authorName: log.authorName,
        minutes: log.minutes,
        note: log.note,
        createdAt: log.createdAt.toISOString(),
      })),
    },
    request: {
      id: request.id,
      code: request.code,
      title: request.title,
      description: request.description,
      status: request.status as WorkOrderDetailResponse['request']['status'],
      priority: request.priority as WorkOrderDetailResponse['request']['priority'],
      propertyId: request.propertyId,
      unitId: request.unitId,
      requesterName: request.requesterName,
      sla,
    },
  };
}

// -----------------------------------------------------------------------------
// Rules and helpers
// -----------------------------------------------------------------------------

function canDispatch(permissions: ReadonlySet<PermissionKey>): boolean {
  return permissions.has('request.assign') || permissions.has('request.view_all');
}

function requireDispatcher(scope: TenantScope): void {
  if (!canDispatch(scope.permissions)) {
    throw new AppError('FORBIDDEN', 403, 'لا تملك الصلاحية اللازمة لهذا الإجراء.');
  }
}

/**
 * Refuses checklist and work-log writes on a finished order.
 *
 * `update` and `assign` already refuse these states; the two child collections did
 * not, so a completed order's checklist could still be rewritten and its logged
 * minutes changed — the one place a "what was done" record has to be trustworthy.
 */
function assertOrderIsEditable(order: { status: string }): void {
  if (order.status === 'completed' || order.status === 'cancelled') {
    throw new AppError('ILLEGAL_TRANSITION', 409, 'لا يمكن تعديل أمر عمل منته.', [
      { path: 'status', message: `a ${order.status} work order cannot be edited` },
    ]);
  }
}

async function requireOpenRequest(tx: Transaction, tenantId: string, requestId: string) {
  const [row] = await tx
    .select({
      id: maintenanceRequests.id,
      status: maintenanceRequests.status,
    })
    .from(maintenanceRequests)
    .where(
      and(
        eq(maintenanceRequests.tenantId, tenantId),
        eq(maintenanceRequests.id, requestId),
        isNull(maintenanceRequests.deletedAt),
      ),
    );

  if (!row) throw notFound('الطلب غير موجود.');
  if (FROZEN_REQUEST_STATUSES.has(row.status)) {
    throw new AppError('ILLEGAL_TRANSITION', 409, 'لا يمكن إضافة عمل لطلب منته.', [
      { path: 'status', message: `a ${row.status} request cannot receive work orders` },
    ]);
  }
  return row;
}

async function requireAssignableMember(tx: Transaction, tenantId: string, memberId: string) {
  const [row] = await tx
    .select({
      id: organizationMembers.id,
      availability: organizationMembers.availability,
      status: organizationMembers.status,
    })
    .from(organizationMembers)
    .where(
      and(
        eq(organizationMembers.tenantId, tenantId),
        eq(organizationMembers.id, memberId),
        eq(organizationMembers.status, 'active'),
      ),
    );

  if (!row) throw notFound('العضو غير موجود.');
  return row;
}

/**
 * The tenant's cap, read from `organizations.settings`.
 *
 * Read through `readOrganizationSettings` rather than by reaching into the jsonb
 * here: the defaults, the key names, and the range check are the settings
 * screen's contract (P10-T3), and a second reader that believed `0` meant
 * "unlimited" would refill a technician's queue the moment somebody saved the
 * form.
 */
async function maxOpenWorkOrders(tx: Transaction, tenantId: string): Promise<number> {
  const [row] = await tx
    .select({ settings: organizations.settings })
    .from(organizations)
    .where(eq(organizations.id, tenantId));

  return readOrganizationSettings(row?.settings).maxOpenWorkOrdersPerTechnician;
}

/** Live open orders assigned to this member, excluding the order being assigned. */
async function openWorkOrderCount(
  tx: Transaction,
  tenantId: string,
  memberId: string,
  exceptWorkOrderId: string,
): Promise<number> {
  const [row] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(workOrderAssignments)
    .innerJoin(
      workOrders,
      and(
        eq(workOrders.id, workOrderAssignments.workOrderId),
        eq(workOrders.tenantId, workOrderAssignments.tenantId),
      ),
    )
    .where(
      and(
        eq(workOrderAssignments.tenantId, tenantId),
        eq(workOrderAssignments.memberId, memberId),
        isNull(workOrderAssignments.unassignedAt),
        inArray(workOrders.status, OPEN_STATUSES),
        isNull(workOrders.deletedAt),
        sql`${workOrders.id} <> ${exceptWorkOrderId}::uuid`,
      ),
    );

  return row?.count ?? 0;
}

/** Whether new work orders should be staffed automatically (P6-T4). */
async function autoAssignEnabled(tx: Transaction, tenantId: string): Promise<boolean> {
  const [row] = await tx
    .select({ settings: organizations.settings })
    .from(organizations)
    .where(eq(organizations.id, tenantId));

  return readOrganizationSettings(row?.settings).autoAssignWorkOrders;
}

/**
 * Picks and records the best eligible technician for an order, inside the
 * caller's transaction.
 *
 * The candidate set is built from four facts the dispatch board already owns:
 * active membership, availability, the permission that lets someone execute
 * work, and current workload (with same-property affinity as a tie-break). No
 * candidate is a valid outcome: the order stays unassigned and an event records
 * why, which is what P8 turns into a dispatcher notification (edge Q51).
 */
async function autoAssignInTx(
  tx: Transaction,
  scope: TenantScope,
  workOrderId: string,
  requestId: string,
): Promise<{ memberId: string | null; created: CreatedNotification[] }> {
  const [request] = await tx
    .select({ propertyId: maintenanceRequests.propertyId })
    .from(maintenanceRequests)
    .where(
      and(eq(maintenanceRequests.tenantId, scope.tenantId), eq(maintenanceRequests.id, requestId)),
    );
  if (!request) return { memberId: null, created: [] };

  const members = await tx
    .select({ id: organizationMembers.id, availability: organizationMembers.availability })
    .from(organizationMembers)
    .where(
      and(
        eq(organizationMembers.tenantId, scope.tenantId),
        eq(organizationMembers.status, 'active'),
      ),
    );

  if (members.length === 0) {
    await recordEvent(tx, scope, requestId, 'work_order_auto_assign_failed', {
      workOrderId,
      reason: 'NO_ACTIVE_MEMBERS',
    });
    return { memberId: null, created: [] };
  }

  const grantRows = await tx
    .select({
      memberId: memberRoles.memberId,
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
    .innerJoin(
      rolePermissions,
      and(eq(rolePermissions.roleId, roles.id), eq(rolePermissions.tenantId, roles.tenantId)),
    )
    .where(eq(memberRoles.tenantId, scope.tenantId));

  const grantsByMember = new Map<string, RoleGrants[]>();
  for (const row of grantRows) {
    const held = grantsByMember.get(row.memberId) ?? [];
    let role = held.find((entry) => entry.roleKey === row.roleId);
    if (role === undefined) {
      role = { roleKey: row.roleId, disabled: row.disabled, grants: [] };
      held.push(role);
    }
    (role.grants as PermissionGrant[]).push({
      permission: row.permission as PermissionKey,
      effect: row.effect as PermissionGrant['effect'],
    });
    grantsByMember.set(row.memberId, held);
  }

  const workloadRows = await tx
    .select({
      memberId: workOrderAssignments.memberId,
      openOrders: sql<number>`count(*)::int`,
      samePropertyOrders: sql<number>`(count(*) filter (
        where ${maintenanceRequests.propertyId} = ${request.propertyId}
      ))::int`,
    })
    .from(workOrderAssignments)
    .innerJoin(
      workOrders,
      and(
        eq(workOrders.id, workOrderAssignments.workOrderId),
        eq(workOrders.tenantId, workOrderAssignments.tenantId),
      ),
    )
    .innerJoin(
      maintenanceRequests,
      and(
        eq(maintenanceRequests.id, workOrders.requestId),
        eq(maintenanceRequests.tenantId, workOrders.tenantId),
      ),
    )
    .where(
      and(
        eq(workOrderAssignments.tenantId, scope.tenantId),
        isNull(workOrderAssignments.unassignedAt),
        inArray(workOrders.status, OPEN_STATUSES),
        isNull(workOrders.deletedAt),
        sql`${workOrders.id} <> ${workOrderId}::uuid`,
      ),
    )
    .groupBy(workOrderAssignments.memberId);

  const workload = new Map(workloadRows.map((row) => [row.memberId, row]));
  const candidates: AutoAssignCandidate[] = members.map((member) => ({
    memberId: member.id,
    availability: member.availability as AutoAssignCandidate['availability'],
    permissions: evaluatePermissions(grantsByMember.get(member.id) ?? []),
    openOrders: workload.get(member.id)?.openOrders ?? 0,
    samePropertyOrders: workload.get(member.id)?.samePropertyOrders ?? 0,
  }));

  const cap = await maxOpenWorkOrders(tx, scope.tenantId);
  const picked = pickAutoAssignee(candidates, cap);

  if (picked === null) {
    await recordEvent(tx, scope, requestId, 'work_order_auto_assign_failed', {
      workOrderId,
      reason: 'NO_ELIGIBLE_TECHNICIAN',
    });
    return { memberId: null, created: [] };
  }

  const inserted = await tx
    .insert(workOrderAssignments)
    .values({ tenantId: scope.tenantId, workOrderId, memberId: picked, role: 'lead' })
    .onConflictDoNothing()
    .returning({ id: workOrderAssignments.id });

  let created: CreatedNotification[] = [];

  if (inserted.length > 0) {
    await recordEvent(tx, scope, requestId, 'work_order_auto_assigned', {
      workOrderId,
      memberId: picked,
    });

    // The picked technician is told exactly as a manual assignment tells them.
    // Auto-assignment used to be silent, which made "the system staffed it" and
    // "nobody knows they have work" the same event on the technician's phone.
    if (picked !== scope.membershipId) {
      const assigned = await notify(tx, {
        tenantId: scope.tenantId,
        recipientMemberId: picked,
        type: 'work_order_assigned',
        requestId,
        payload: { requestId, workOrderId, role: 'lead' },
        entityId: workOrderId,
        version: picked,
      });
      if (assigned !== null) created.push(assigned);
    }

    created = [...created, ...(await syncRequestStatus(tx, scope, requestId, workOrderId))];
  }

  return { memberId: picked, created };
}

/**
 * The requester of a work order's parent request.
 *
 * Only the realtime audience needs it: `workorder.status_changed` names the
 * requester's room so the person waiting on the job sees the state move without
 * polling. `null` means the request row is gone, which the order's join already
 * makes impossible — the caller treats it as "nobody to name" regardless.
 */
async function requestRequester(
  tx: Transaction,
  tenantId: string,
  requestId: string,
): Promise<string | null> {
  const [row] = await tx
    .select({ requesterMemberId: maintenanceRequests.requesterMemberId })
    .from(maintenanceRequests)
    .where(and(eq(maintenanceRequests.tenantId, tenantId), eq(maintenanceRequests.id, requestId)));
  return row?.requesterMemberId ?? null;
}

/**
 * Re-derives the request status from its live orders and writes only a change.
 *
 * `aggregateRequestStatus` returns `null` when the input implies nothing (no
 * orders, or all cancelled), which is the signal to leave the parent alone: a
 * request with no jobs is still whatever a person triaged it to.
 */
async function syncRequestStatus(
  tx: Transaction,
  scope: TenantScope,
  requestId: string,
  workOrderId: string,
): Promise<CreatedNotification[]> {
  const [request] = await tx
    .select({
      status: maintenanceRequests.status,
      version: maintenanceRequests.version,
      requesterMemberId: maintenanceRequests.requesterMemberId,
    })
    .from(maintenanceRequests)
    .where(
      and(eq(maintenanceRequests.tenantId, scope.tenantId), eq(maintenanceRequests.id, requestId)),
    );
  if (!request) return [];

  const rows = await tx
    .select({ status: workOrders.status })
    .from(workOrders)
    .where(
      and(
        eq(workOrders.tenantId, scope.tenantId),
        eq(workOrders.requestId, requestId),
        isNull(workOrders.deletedAt),
      ),
    );

  const derived = aggregateRequestStatus(
    rows.map((row) => ({ status: row.status as WorkOrderStatus })),
  );
  if (derived === null || derived === request.status) return [];

  // The derived write is still a request transition, so it must obey the same
  // terminal rules as the manual door: a cancelled, rejected or closed request
  // is not resurrected by moving a child order, and a resolved one can only stay
  // resolved (reopening goes through `reopen` with its reason and window).
  if (request.status === 'cancelled' || request.status === 'rejected') return [];
  if (request.status === 'closed') return [];
  if (request.status === 'resolved' && derived !== 'resolved') return [];

  const now = new Date();
  const updated = await tx
    .update(maintenanceRequests)
    .set({
      status: derived,
      resolvedAt: derived === 'resolved' ? now : null,
      version: request.version + 1,
      updatedAt: now,
    })
    .where(
      and(
        eq(maintenanceRequests.tenantId, scope.tenantId),
        eq(maintenanceRequests.id, requestId),
        eq(maintenanceRequests.status, request.status),
        eq(maintenanceRequests.version, request.version),
      ),
    )
    .returning({ id: maintenanceRequests.id });

  if (updated.length === 0) return [];

  await tx.insert(activityEvents).values({
    tenantId: scope.tenantId,
    requestId,
    type: 'status_changed',
    actorMemberId: scope.membershipId,
    data: { from: request.status, to: derived, derivedFromWorkOrders: true, workOrderId },
  });

  // A derived status is still a status change, so the clock follows it the same way
  // it follows a manual one: finishing the last work order resolves the request and
  // must stop the resolution clock, or every job completed through this path would
  // breach later for no reason.
  await applyRequestStatus(tx, scope.tenantId, requestId, derived, now);

  // …and the requester is told, exactly as a manual move tells them. This is the
  // gap the P8 audit recorded: a technician completing the last work order used to
  // resolve the request silently.
  return notifyStatusChange(tx, {
    tenantId: scope.tenantId,
    actorMemberId: scope.membershipId,
    requesterMemberId: request.requesterMemberId,
    requestId,
    status: derived,
    version: request.version + 1,
  });
}

function mapOrder(row: OrderRow, sla?: WorkOrderSummary['sla']): WorkOrderSummary {
  return {
    id: row.id,
    requestId: row.requestId,
    requestCode: row.requestCode,
    requestTitle: row.requestTitle,
    requestPriority: row.requestPriority as WorkOrderSummary['requestPriority'],
    title: row.title,
    status: row.status as WorkOrderSummary['status'],
    scheduledAt: row.scheduledAt?.toISOString() ?? null,
    startedAt: row.startedAt?.toISOString() ?? null,
    completedAt: row.completedAt?.toISOString() ?? null,
    version: row.version,
    assignmentCount: row.assignmentCount,
    taskCount: row.taskCount,
    tasksDone: row.tasksDone,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    // Omitted, not `null`, when no badge was fetched: `null` means "this tenant has
    // no policy", and the only caller that does not fetch is the detail's nested
    // orders — where claiming "no policy" would be a guess.
    ...(sla !== undefined ? { sla } : {}),
  };
}
