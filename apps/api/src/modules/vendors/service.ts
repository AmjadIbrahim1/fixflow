import {
  maintenanceRequests,
  organizationMembers,
  properties,
  units,
  users,
  vendorQuotes,
  vendors,
  withTenant,
  workOrderTasks,
  workOrderVendorAssignments,
  workOrders,
  type Database,
  type Transaction,
} from '@fixflow/db';
import { AppError, canTransitionQuote } from '@fixflow/shared';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';

import { isUniqueViolation } from '../../lib/pg-errors.js';
import { notFound } from '../../lib/tenant-rows.js';

import type { TenantScope } from '../../lib/tenant-scope.js';
import type {
  AssignVendorRequest,
  CreateVendorQuoteRequest,
  CreateVendorRequest,
  DecideVendorQuoteRequest,
  UnassignVendorRequest,
  UpdateVendorRequest,
  Vendor,
  VendorAssignmentResponse,
  VendorListResponse,
  VendorQuote,
  VendorQuoteListQuery,
  VendorQuoteListResponse,
  VendorQuoteResponse,
  VendorResponse,
  VendorWorkOrderDetailResponse,
  VendorWorkOrderListResponse,
} from '@fixflow/contracts';
import type { PermissionKey } from '@fixflow/shared';
import type { SQL } from 'drizzle-orm';

/**
 * Vendors, their engagements, and their quotes (P10-T4).
 *
 * Three rules shape the module:
 *
 *  1. **The vendor list is an administrative surface**, not a directory: every
 *     operation except the firm's own queue needs `vendor.manage`. A telephone
 *     number in this table is a business relationship, not public data.
 *  2. **Handing work to a firm is dispatching**, so it needs `request.assign` —
 *     the same capability that assigns a technician. Deciding the price is a
 *     *different* capability (`quote.approve`), because the person who can start
 *     a job is not necessarily the person who may commit money (edgeCases Q89).
 *  3. **A vendor sees the job, never the resident.** The `/me` projections carry
 *     the report's text, the property name and the unit label, the checklist, and
 *     the firm's own quotes. No requester name, phone, email, or internal note
 *     crosses that boundary (edgeCases Q24 and its follow-up).
 *
 * Vendor identity is resolved from the *account*: the caller's membership row is
 * joined to `vendors.user_id` inside the tenant. That is why the portal needs no
 * extra permission — being linked to a vendor record **is** the authority to see
 * that vendor's work, and nothing else.
 */

/** Live orders count against a firm's plate; finished ones do not. */
const OPEN_WORK_ORDER_STATUSES = ['assigned', 'in_progress', 'waiting_parts'] as const;

/** The vendor list's columns, with the two counts the screen renders. */
const vendorSelection = {
  id: vendors.id,
  name: vendors.name,
  contactName: vendors.contactName,
  email: vendors.email,
  phone: vendors.phone,
  notes: vendors.notes,
  isActive: vendors.isActive,
  userId: vendors.userId,
  createdAt: vendors.createdAt,
  updatedAt: vendors.updatedAt,
  linkedMemberName: sql<string | null>`(
    select u.name
      from organization_members m
      join users u on u.id = m.user_id
     where m.tenant_id = "vendors"."tenant_id"
       and m.user_id = "vendors"."user_id"
     limit 1
  )`,
  openWorkOrders: sql<number>`(
    select count(*)::int
      from work_order_vendor_assignments wa
      join work_orders wo
        on wo.id = wa.work_order_id and wo.tenant_id = wa.tenant_id
     where wa.tenant_id = "vendors"."tenant_id"
       and wa.vendor_id = "vendors"."id"
       and wa.unassigned_at is null
       and wo.deleted_at is null
       and wo.status in ('assigned', 'in_progress', 'waiting_parts')
  )`,
  quotesAwaitingDecision: sql<number>`(
    select count(*)::int
      from vendor_quotes q
     where q.tenant_id = "vendors"."tenant_id"
       and q.vendor_id = "vendors"."id"
       and q.status = 'submitted'
  )`,
};

/** A quote with the work-order and vendor context the screens render. */
const quoteSelection = {
  id: vendorQuotes.id,
  workOrderId: vendorQuotes.workOrderId,
  workOrderTitle: workOrders.title,
  requestCode: maintenanceRequests.code,
  vendorId: vendorQuotes.vendorId,
  vendorName: vendors.name,
  amount: vendorQuotes.amount,
  currency: vendorQuotes.currency,
  status: vendorQuotes.status,
  note: vendorQuotes.note,
  submittedAt: vendorQuotes.submittedAt,
  decidedAt: vendorQuotes.decidedAt,
  decidedByName: users.name,
  createdAt: vendorQuotes.createdAt,
  updatedAt: vendorQuotes.updatedAt,
};

interface QuoteRow {
  id: string;
  workOrderId: string;
  workOrderTitle: string;
  requestCode: string;
  vendorId: string;
  vendorName: string;
  amount: string;
  currency: string;
  status: string;
  note: string | null;
  submittedAt: Date | null;
  decidedAt: Date | null;
  decidedByName: string | null;
  createdAt: Date;
  updatedAt: Date;
}

interface VendorRow {
  id: string;
  name: string;
  contactName: string | null;
  email: string | null;
  phone: string | null;
  notes: string | null;
  isActive: boolean;
  userId: string | null;
  createdAt: Date;
  updatedAt: Date;
  linkedMemberName: string | null;
  openWorkOrders: number;
  quotesAwaitingDecision: number;
}

export interface VendorServiceOptions {
  db: Database;
}

export class VendorService {
  private readonly db: Database;

  constructor(options: VendorServiceOptions) {
    this.db = options.db;
  }

  /** The tenant's vendors, retired ones included so the screen can show them. */
  async list(scope: TenantScope): Promise<VendorListResponse> {
    this.require(scope, 'vendor.manage');

    return withTenant(this.db, scope.tenantId, async (tx) => {
      const rows = await tx
        .select(vendorSelection)
        .from(vendors)
        .where(and(eq(vendors.tenantId, scope.tenantId), isNull(vendors.deletedAt)))
        .orderBy(desc(vendors.isActive), asc(vendors.name));

      return { data: rows.map((row) => mapVendor(row as VendorRow)) };
    });
  }

  /** Adds a firm to the tenant's vendor list. */
  async create(scope: TenantScope, input: CreateVendorRequest): Promise<VendorResponse> {
    this.require(scope, 'vendor.manage');

    return withTenant(this.db, scope.tenantId, async (tx) => {
      if (input.userId !== undefined) {
        await requireMemberForUser(tx, scope.tenantId, input.userId);
      }

      try {
        const [row] = await tx
          .insert(vendors)
          .values({
            tenantId: scope.tenantId,
            name: input.name,
            contactName: input.contactName ?? null,
            email: input.email ?? null,
            phone: input.phone ?? null,
            notes: input.notes ?? null,
            userId: input.userId ?? null,
          })
          .returning({ id: vendors.id });

        if (row === undefined) throw new Error('createVendor: insert returned no row');

        return { vendor: await this.loadVendor(tx, scope.tenantId, row.id) };
      } catch (error) {
        throw translateVendorError(error);
      }
    });
  }

  /** Edits a firm: contact details, the portal link, or the retired flag. */
  async update(
    scope: TenantScope,
    vendorId: string,
    input: UpdateVendorRequest,
  ): Promise<VendorResponse> {
    this.require(scope, 'vendor.manage');

    return withTenant(this.db, scope.tenantId, async (tx) => {
      await this.findVendor(tx, scope.tenantId, vendorId);

      if (input.userId !== undefined && input.userId !== null) {
        await requireMemberForUser(tx, scope.tenantId, input.userId);
      }

      try {
        await tx
          .update(vendors)
          .set({
            ...(input.name === undefined ? {} : { name: input.name }),
            ...(input.contactName === undefined ? {} : { contactName: input.contactName }),
            ...(input.email === undefined ? {} : { email: input.email }),
            ...(input.phone === undefined ? {} : { phone: input.phone }),
            ...(input.notes === undefined ? {} : { notes: input.notes }),
            ...(input.userId === undefined ? {} : { userId: input.userId }),
            ...(input.isActive === undefined ? {} : { isActive: input.isActive }),
            updatedAt: new Date(),
          })
          .where(and(eq(vendors.tenantId, scope.tenantId), eq(vendors.id, vendorId)));
      } catch (error) {
        throw translateVendorError(error);
      }

      return { vendor: await this.loadVendor(tx, scope.tenantId, vendorId) };
    });
  }

  /**
   * Soft-deletes a firm.
   *
   * The row stays: its quotes and the work orders it held are history, and P11
   * reads those quotes into invoices. Retiring (`isActive: false`) is the lesser
   * action — it hides the firm from new assignments but keeps it on screen.
   */
  async remove(scope: TenantScope, vendorId: string): Promise<void> {
    this.require(scope, 'vendor.manage');

    await withTenant(this.db, scope.tenantId, async (tx) => {
      await this.findVendor(tx, scope.tenantId, vendorId);

      const live = await tx
        .select({ id: workOrderVendorAssignments.id })
        .from(workOrderVendorAssignments)
        .innerJoin(
          workOrders,
          and(
            eq(workOrders.id, workOrderVendorAssignments.workOrderId),
            eq(workOrders.tenantId, workOrderVendorAssignments.tenantId),
          ),
        )
        .where(
          and(
            eq(workOrderVendorAssignments.tenantId, scope.tenantId),
            eq(workOrderVendorAssignments.vendorId, vendorId),
            isNull(workOrderVendorAssignments.unassignedAt),
            inArray(workOrders.status, [...OPEN_WORK_ORDER_STATUSES]),
            isNull(workOrders.deletedAt),
          ),
        )
        .limit(1);

      if (live.length > 0) {
        throw new AppError(
          'CONFLICT',
          409,
          'لا يمكن حذف مورّد لديه أوامر عمل مفتوحة. أنهِ العمل أو ألغِ الإسناد أولًا.',
          [{ path: 'vendorId', message: 'vendor still holds open work orders' }],
        );
      }

      await tx
        .update(vendors)
        .set({ deletedAt: new Date(), isActive: false, updatedAt: new Date() })
        .where(and(eq(vendors.tenantId, scope.tenantId), eq(vendors.id, vendorId)));
    });
  }

  /**
   * Hands a work order to a firm.
   *
   * A second live vendor is refused rather than replaced: which firm is on the job
   * is a fact the tenant should end explicitly, not one that changes because
   * somebody pressed assign twice.
   */
  async assign(
    scope: TenantScope,
    workOrderId: string,
    input: AssignVendorRequest,
  ): Promise<VendorAssignmentResponse> {
    this.require(scope, 'request.assign');

    return withTenant(this.db, scope.tenantId, async (tx) => {
      const order = await requireWorkOrder(tx, scope.tenantId, workOrderId);
      const vendor = await this.findVendor(tx, scope.tenantId, input.vendorId);

      if (!vendor.isActive) {
        throw new AppError('CONFLICT', 409, 'هذا المورّد متوقف ولا يمكن إسناد عمل جديد له.', [
          { path: 'vendorId', message: 'vendor is retired' },
        ]);
      }

      if (order.status === 'completed' || order.status === 'cancelled') {
        throw new AppError('ILLEGAL_TRANSITION', 409, 'لا يمكن إسناد أمر عمل منته.', [
          { path: 'status', message: `a ${order.status} work order cannot be assigned` },
        ]);
      }

      const live = await tx
        .select({
          id: workOrderVendorAssignments.id,
          vendorId: workOrderVendorAssignments.vendorId,
        })
        .from(workOrderVendorAssignments)
        .where(
          and(
            eq(workOrderVendorAssignments.tenantId, scope.tenantId),
            eq(workOrderVendorAssignments.workOrderId, workOrderId),
            isNull(workOrderVendorAssignments.unassignedAt),
          ),
        )
        .limit(1);

      const existing = live[0];
      if (existing !== undefined) {
        if (existing.vendorId === input.vendorId) {
          throw new AppError('CONFLICT', 409, 'هذا المورّد مسند لهذا الأمر بالفعل.', [
            { path: 'vendorId', message: 'already assigned' },
          ]);
        }
        throw new AppError('CONFLICT', 409, 'أمر العمل مسند لمورّد آخر. ألغِ الإسناد أولًا.', [
          { path: 'vendorId', message: 'another vendor holds this order' },
        ]);
      }

      const [row] = await tx
        .insert(workOrderVendorAssignments)
        .values({
          tenantId: scope.tenantId,
          workOrderId,
          vendorId: input.vendorId,
          assignedByMemberId: scope.membershipId,
        })
        .returning({
          workOrderId: workOrderVendorAssignments.workOrderId,
          vendorId: workOrderVendorAssignments.vendorId,
          assignedAt: workOrderVendorAssignments.assignedAt,
          unassignedAt: workOrderVendorAssignments.unassignedAt,
        });

      if (row === undefined) throw new Error('assignVendor: insert returned no row');

      return {
        assignment: {
          workOrderId: row.workOrderId,
          vendorId: row.vendorId,
          vendorName: vendor.name,
          assignedAt: row.assignedAt.toISOString(),
          unassignedAt: row.unassignedAt?.toISOString() ?? null,
        },
      };
    });
  }

  /** Ends a firm's engagement on a work order. */
  async unassign(
    scope: TenantScope,
    workOrderId: string,
    input: UnassignVendorRequest,
  ): Promise<VendorAssignmentResponse> {
    this.require(scope, 'request.assign');

    return withTenant(this.db, scope.tenantId, async (tx) => {
      const vendor = await this.findVendor(tx, scope.tenantId, input.vendorId);

      const [row] = await tx
        .update(workOrderVendorAssignments)
        .set({ unassignedAt: new Date() })
        .where(
          and(
            eq(workOrderVendorAssignments.tenantId, scope.tenantId),
            eq(workOrderVendorAssignments.workOrderId, workOrderId),
            eq(workOrderVendorAssignments.vendorId, input.vendorId),
            isNull(workOrderVendorAssignments.unassignedAt),
          ),
        )
        .returning({
          workOrderId: workOrderVendorAssignments.workOrderId,
          vendorId: workOrderVendorAssignments.vendorId,
          assignedAt: workOrderVendorAssignments.assignedAt,
          unassignedAt: workOrderVendorAssignments.unassignedAt,
        });

      if (row === undefined) throw notFound('الإسناد غير موجود.');

      return {
        assignment: {
          workOrderId: row.workOrderId,
          vendorId: row.vendorId,
          vendorName: vendor.name,
          assignedAt: row.assignedAt.toISOString(),
          unassignedAt: row.unassignedAt?.toISOString() ?? null,
        },
      };
    });
  }

  /**
   * Every quote in the tenant, newest first.
   *
   * The queue screen asks for `status=submitted`; the work-order screen asks for
   * one order's quotes. Both are the same read with a filter, because two
   * endpoints would be two places to forget the vendor name join.
   */
  async listQuotes(
    scope: TenantScope,
    query: VendorQuoteListQuery,
  ): Promise<VendorQuoteListResponse> {
    this.require(scope, 'vendor.manage');

    return withTenant(this.db, scope.tenantId, async (tx) => {
      const filters: SQL[] = [eq(vendorQuotes.tenantId, scope.tenantId)];
      if (query.status !== undefined) filters.push(eq(vendorQuotes.status, query.status));
      if (query.workOrderId !== undefined) {
        filters.push(eq(vendorQuotes.workOrderId, query.workOrderId));
      }

      const rows = await this.selectQuotes(tx, filters, 200);
      return { data: rows };
    });
  }

  /** A draft on a firm's behalf — the quote that arrived by telephone. */
  async createQuote(
    scope: TenantScope,
    vendorId: string,
    input: CreateVendorQuoteRequest,
  ): Promise<VendorQuoteResponse> {
    this.require(scope, 'vendor.manage');

    return withTenant(this.db, scope.tenantId, async (tx) => {
      const vendor = await this.findVendor(tx, scope.tenantId, vendorId);
      if (!vendor.isActive) {
        throw new AppError('CONFLICT', 409, 'هذا المورّد متوقف ولا يمكن تسجيل عرض سعر له.', [
          { path: 'vendorId', message: 'vendor is retired' },
        ]);
      }

      await requireWorkOrder(tx, scope.tenantId, input.workOrderId);
      await this.assertNoLiveQuote(tx, scope.tenantId, input.workOrderId, vendorId);

      const [row] = await tx
        .insert(vendorQuotes)
        .values({
          tenantId: scope.tenantId,
          workOrderId: input.workOrderId,
          vendorId,
          amount: input.amount,
          note: input.note ?? null,
        })
        .returning({ id: vendorQuotes.id });

      if (row === undefined) throw new Error('createVendorQuote: insert returned no row');

      return { quote: await this.loadQuote(tx, scope.tenantId, row.id) };
    });
  }

  /**
   * Submits a draft for decision.
   *
   * Allowed for the firm that owns it (the portal's "send" button) and for the
   * operations team (`vendor.manage`, for the quote that arrived by telephone).
   * The lifecycle edge is the same for both, so it is checked here once.
   */
  async submitQuote(scope: TenantScope, quoteId: string): Promise<VendorQuoteResponse> {
    return withTenant(this.db, scope.tenantId, async (tx) => {
      const existing = await this.findQuote(tx, scope.tenantId, quoteId);

      if (!scope.permissions.has('vendor.manage')) {
        const own = await resolveVendorForCaller(tx, scope);
        if (own === null || own.id !== existing.vendorId) {
          throw notFound('عرض السعر غير موجود.');
        }
      }

      if (!canTransitionQuote(asQuoteStatus(existing.status), 'submitted')) {
        throw new AppError('ILLEGAL_TRANSITION', 409, 'لا يمكن إرسال عرض السعر من حالته الحالية.', [
          { path: 'status', message: `a ${existing.status} quote cannot be submitted` },
        ]);
      }

      await tx
        .update(vendorQuotes)
        .set({ status: 'submitted', submittedAt: new Date(), updatedAt: new Date() })
        .where(and(eq(vendorQuotes.tenantId, scope.tenantId), eq(vendorQuotes.id, quoteId)));

      return { quote: await this.loadQuote(tx, scope.tenantId, quoteId) };
    });
  }

  /**
   * Approves or rejects a submitted quote (edgeCases Q89).
   *
   * `quote.approve` is the guard, not `request.assign` and not
   * `workorder.update_status`: a technician who is assigned the job cannot commit
   * the tenant's money, and a dispatcher who can hand out work is not necessarily
   * the budget holder either.
   */
  async decideQuote(
    scope: TenantScope,
    quoteId: string,
    input: DecideVendorQuoteRequest,
  ): Promise<VendorQuoteResponse> {
    this.require(scope, 'quote.approve');

    const next = input.decision === 'approve' ? 'approved' : 'rejected';

    return withTenant(this.db, scope.tenantId, async (tx) => {
      const existing = await this.findQuote(tx, scope.tenantId, quoteId);

      if (!canTransitionQuote(asQuoteStatus(existing.status), next)) {
        throw new AppError(
          'ILLEGAL_TRANSITION',
          409,
          next === 'approved'
            ? 'لا يمكن اعتماد عرض سعر غير مُرسل.'
            : 'لا يمكن رفض عرض سعر غير مُرسل.',
          [{ path: 'status', message: `a ${existing.status} quote cannot be ${next}` }],
        );
      }

      await tx
        .update(vendorQuotes)
        .set({
          status: next,
          decidedAt: new Date(),
          decidedByMemberId: scope.membershipId,
          ...(input.note === undefined ? {} : { note: input.note }),
          updatedAt: new Date(),
        })
        .where(and(eq(vendorQuotes.tenantId, scope.tenantId), eq(vendorQuotes.id, quoteId)));

      return { quote: await this.loadQuote(tx, scope.tenantId, quoteId) };
    });
  }

  // ---------------------------------------------------------------------------
  // The firm's own portal
  // ---------------------------------------------------------------------------

  /** The live work orders handed to the caller's firm. */
  async myWorkOrders(scope: TenantScope): Promise<VendorWorkOrderListResponse> {
    return withTenant(this.db, scope.tenantId, async (tx) => {
      const vendor = await requireVendorForCaller(tx, scope);

      const rows = await tx
        .select({
          id: workOrders.id,
          title: workOrders.title,
          status: workOrders.status,
          scheduledAt: workOrders.scheduledAt,
          startedAt: workOrders.startedAt,
          completedAt: workOrders.completedAt,
          requestCode: maintenanceRequests.code,
          requestTitle: maintenanceRequests.title,
          requestPriority: maintenanceRequests.priority,
          openQuoteStatus: sql<string | null>`(
            select q.status from vendor_quotes q
             where q.tenant_id = "work_orders"."tenant_id"
               and q.work_order_id = "work_orders"."id"
               and q.vendor_id = ${vendor.id}
               and q.status in ('draft', 'submitted')
             limit 1
          )`,
        })
        .from(workOrderVendorAssignments)
        .innerJoin(
          workOrders,
          and(
            eq(workOrders.id, workOrderVendorAssignments.workOrderId),
            eq(workOrders.tenantId, workOrderVendorAssignments.tenantId),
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
            eq(workOrderVendorAssignments.tenantId, scope.tenantId),
            eq(workOrderVendorAssignments.vendorId, vendor.id),
            isNull(workOrderVendorAssignments.unassignedAt),
            isNull(workOrders.deletedAt),
          ),
        )
        .orderBy(asc(workOrders.scheduledAt), desc(workOrders.createdAt));

      return {
        data: rows.map((row) => ({
          id: row.id,
          title: row.title,
          status: row.status as VendorWorkOrderListResponse['data'][number]['status'],
          scheduledAt: row.scheduledAt?.toISOString() ?? null,
          startedAt: row.startedAt?.toISOString() ?? null,
          completedAt: row.completedAt?.toISOString() ?? null,
          requestCode: row.requestCode,
          requestTitle: row.requestTitle,
          requestPriority:
            row.requestPriority as VendorWorkOrderListResponse['data'][number]['requestPriority'],
          openQuoteStatus: row.openQuoteStatus === null ? null : asQuoteStatus(row.openQuoteStatus),
        })),
      };
    });
  }

  /**
   * One assigned job, as the firm sees it.
   *
   * Everything the contractor needs and nothing about the resident: the report's
   * text, the property name, the unit label, the checklist, and the firm's own
   * quotes. The requester's name is deliberately absent — a vendor who can see it
   * can also phone them, which is a relationship the tenant did not create.
   */
  async myWorkOrder(
    scope: TenantScope,
    workOrderId: string,
  ): Promise<VendorWorkOrderDetailResponse> {
    return withTenant(this.db, scope.tenantId, async (tx) => {
      const vendor = await requireVendorForCaller(tx, scope);

      const [row] = await tx
        .select({
          id: workOrders.id,
          title: workOrders.title,
          status: workOrders.status,
          scheduledAt: workOrders.scheduledAt,
          startedAt: workOrders.startedAt,
          completedAt: workOrders.completedAt,
          requestCode: maintenanceRequests.code,
          requestTitle: maintenanceRequests.title,
          requestDescription: maintenanceRequests.description,
          requestPriority: maintenanceRequests.priority,
          requestStatus: maintenanceRequests.status,
          propertyName: properties.name,
          unitLabel: units.label,
        })
        .from(workOrderVendorAssignments)
        .innerJoin(
          workOrders,
          and(
            eq(workOrders.id, workOrderVendorAssignments.workOrderId),
            eq(workOrders.tenantId, workOrderVendorAssignments.tenantId),
          ),
        )
        .innerJoin(
          maintenanceRequests,
          and(
            eq(maintenanceRequests.id, workOrders.requestId),
            eq(maintenanceRequests.tenantId, workOrders.tenantId),
          ),
        )
        .innerJoin(
          properties,
          and(
            eq(properties.id, maintenanceRequests.propertyId),
            eq(properties.tenantId, maintenanceRequests.tenantId),
          ),
        )
        .leftJoin(
          units,
          and(
            eq(units.id, maintenanceRequests.unitId),
            eq(units.tenantId, maintenanceRequests.tenantId),
          ),
        )
        .where(
          and(
            eq(workOrderVendorAssignments.tenantId, scope.tenantId),
            eq(workOrderVendorAssignments.workOrderId, workOrderId),
            eq(workOrderVendorAssignments.vendorId, vendor.id),
            isNull(workOrderVendorAssignments.unassignedAt),
          ),
        )
        .limit(1);

      // Not assigned to this firm, or no such order: the same 404. A firm must not
      // learn that a job exists by being told it is somebody else's.
      if (row === undefined) throw notFound('أمر العمل غير موجود.');

      const taskRows = await tx
        .select({
          id: workOrderTasks.id,
          position: workOrderTasks.position,
          label: workOrderTasks.label,
          done: workOrderTasks.done,
        })
        .from(workOrderTasks)
        .where(
          and(
            eq(workOrderTasks.tenantId, scope.tenantId),
            eq(workOrderTasks.workOrderId, workOrderId),
          ),
        )
        .orderBy(asc(workOrderTasks.position));

      const quotes = await this.selectQuotes(
        tx,
        [
          eq(vendorQuotes.tenantId, scope.tenantId),
          eq(vendorQuotes.workOrderId, workOrderId),
          eq(vendorQuotes.vendorId, vendor.id),
        ],
        50,
      );

      return {
        workOrder: {
          id: row.id,
          title: row.title,
          status: row.status as VendorWorkOrderDetailResponse['workOrder']['status'],
          scheduledAt: row.scheduledAt?.toISOString() ?? null,
          startedAt: row.startedAt?.toISOString() ?? null,
          completedAt: row.completedAt?.toISOString() ?? null,
          request: {
            code: row.requestCode,
            title: row.requestTitle,
            description: row.requestDescription,
            priority:
              row.requestPriority as VendorWorkOrderDetailResponse['workOrder']['request']['priority'],
            status:
              row.requestStatus as VendorWorkOrderDetailResponse['workOrder']['request']['status'],
            propertyName: row.propertyName,
            unitLabel: row.unitLabel,
          },
          tasks: taskRows,
          quotes,
        },
      };
    });
  }

  /** The caller's firm's quotes, newest first. */
  async myQuotes(scope: TenantScope): Promise<VendorQuoteListResponse> {
    return withTenant(this.db, scope.tenantId, async (tx) => {
      const vendor = await requireVendorForCaller(tx, scope);
      const rows = await this.selectQuotes(tx, [eq(vendorQuotes.vendorId, vendor.id)], 100);
      return { data: rows };
    });
  }

  /**
   * A quote the firm submits for a job it holds.
   *
   * Two refusals that matter: the order must be *theirs* (a 404 otherwise, so the
   * endpoint is not an id oracle), and the previous open offer must be settled —
   * one live price per firm per job keeps "what did we agree?" a single row (the
   * database enforces it too).
   */
  async createMyQuote(
    scope: TenantScope,
    input: CreateVendorQuoteRequest,
  ): Promise<VendorQuoteResponse> {
    return withTenant(this.db, scope.tenantId, async (tx) => {
      const vendor = await requireVendorForCaller(tx, scope);

      const held = await tx
        .select({ id: workOrderVendorAssignments.id })
        .from(workOrderVendorAssignments)
        .where(
          and(
            eq(workOrderVendorAssignments.tenantId, scope.tenantId),
            eq(workOrderVendorAssignments.workOrderId, input.workOrderId),
            eq(workOrderVendorAssignments.vendorId, vendor.id),
            isNull(workOrderVendorAssignments.unassignedAt),
          ),
        )
        .limit(1);

      if (held.length === 0) throw notFound('أمر العمل غير موجود.');

      await this.assertNoLiveQuote(tx, scope.tenantId, input.workOrderId, vendor.id);

      const [row] = await tx
        .insert(vendorQuotes)
        .values({
          tenantId: scope.tenantId,
          workOrderId: input.workOrderId,
          vendorId: vendor.id,
          amount: input.amount,
          note: input.note ?? null,
        })
        .returning({ id: vendorQuotes.id });

      if (row === undefined) throw new Error('createMyQuote: insert returned no row');

      return { quote: await this.loadQuote(tx, scope.tenantId, row.id) };
    });
  }

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

  /** A vendor in this tenant, or a 404 that does not confirm the id exists. */
  private async findVendor(
    tx: Transaction,
    tenantId: string,
    vendorId: string,
  ): Promise<{ id: string; name: string; isActive: boolean }> {
    const [row] = await tx
      .select({ id: vendors.id, name: vendors.name, isActive: vendors.isActive })
      .from(vendors)
      .where(
        and(eq(vendors.tenantId, tenantId), eq(vendors.id, vendorId), isNull(vendors.deletedAt)),
      );

    if (row === undefined) throw notFound('المورّد غير موجود.');
    return row;
  }

  /** The full row behind a response, with both counts. */
  private async loadVendor(tx: Transaction, tenantId: string, vendorId: string): Promise<Vendor> {
    const [row] = await tx
      .select(vendorSelection)
      .from(vendors)
      .where(and(eq(vendors.tenantId, tenantId), eq(vendors.id, vendorId)));

    if (row === undefined) throw notFound('المورّد غير موجود.');
    return mapVendor(row as VendorRow);
  }

  /** One quote in this tenant, or a 404. */
  private async findQuote(
    tx: Transaction,
    tenantId: string,
    quoteId: string,
  ): Promise<{ id: string; vendorId: string; status: string }> {
    const [row] = await tx
      .select({
        id: vendorQuotes.id,
        vendorId: vendorQuotes.vendorId,
        status: vendorQuotes.status,
      })
      .from(vendorQuotes)
      .where(and(eq(vendorQuotes.tenantId, tenantId), eq(vendorQuotes.id, quoteId)));

    if (row === undefined) throw notFound('عرض السعر غير موجود.');
    return row;
  }

  /** The quote as the API renders it, with the joins the screens need. */
  private async loadQuote(
    tx: Transaction,
    tenantId: string,
    quoteId: string,
  ): Promise<VendorQuote> {
    const rows = await this.selectQuotes(
      tx,
      [eq(vendorQuotes.tenantId, tenantId), eq(vendorQuotes.id, quoteId)],
      1,
    );
    const [row] = rows;
    if (row === undefined) throw notFound('عرض السعر غير موجود.');
    return row;
  }

  /**
   * Runs the quote projection with the given filters.
   *
   * One query shape for the queue, one work order's quotes, and one firm's own
   * history: three call sites that would otherwise each write the same four joins
   * and disagree about the vendor-name column the first time one of them changed.
   */
  private async selectQuotes(
    tx: Transaction,
    filters: readonly SQL[],
    limit: number,
  ): Promise<VendorQuote[]> {
    const rows = await tx
      .select(quoteSelection)
      .from(vendorQuotes)
      .innerJoin(
        workOrders,
        and(
          eq(workOrders.id, vendorQuotes.workOrderId),
          eq(workOrders.tenantId, vendorQuotes.tenantId),
        ),
      )
      .innerJoin(
        maintenanceRequests,
        and(
          eq(maintenanceRequests.id, workOrders.requestId),
          eq(maintenanceRequests.tenantId, workOrders.tenantId),
        ),
      )
      .innerJoin(
        vendors,
        and(eq(vendors.id, vendorQuotes.vendorId), eq(vendors.tenantId, vendorQuotes.tenantId)),
      )
      .leftJoin(
        organizationMembers,
        and(
          eq(organizationMembers.id, vendorQuotes.decidedByMemberId),
          eq(organizationMembers.tenantId, vendorQuotes.tenantId),
        ),
      )
      .leftJoin(users, eq(users.id, organizationMembers.userId))
      .where(and(...filters))
      .orderBy(desc(vendorQuotes.createdAt), desc(vendorQuotes.id))
      .limit(limit);

    return rows.map((row) => mapQuote(row as QuoteRow));
  }

  /** Refuses a second live offer for the same firm and job. */
  private async assertNoLiveQuote(
    tx: Transaction,
    tenantId: string,
    workOrderId: string,
    vendorId: string,
  ): Promise<void> {
    const [live] = await tx
      .select({ id: vendorQuotes.id, status: vendorQuotes.status })
      .from(vendorQuotes)
      .where(
        and(
          eq(vendorQuotes.tenantId, tenantId),
          eq(vendorQuotes.workOrderId, workOrderId),
          eq(vendorQuotes.vendorId, vendorId),
          inArray(vendorQuotes.status, ['draft', 'submitted']),
        ),
      )
      .limit(1);

    if (live !== undefined) {
      throw new AppError(
        'CONFLICT',
        409,
        'يوجد عرض سعر مفتوح لهذا المورّد على هذا الأمر. انتظر القرار أو استخدم عرضًا جديدًا بعد الرفض.',
        [{ path: 'workOrderId', message: `an open quote already exists (${live.status})` }],
      );
    }
  }

  /** A capability check inside the service, so a future caller cannot skip it. */
  private require(scope: TenantScope, permission: PermissionKey): void {
    if (scope.permissions.has(permission)) return;
    throw new AppError('FORBIDDEN', 403, 'لا تملك الصلاحية اللازمة لهذا الإجراء.');
  }
}

// -----------------------------------------------------------------------------
// Module helpers
// -----------------------------------------------------------------------------

/** The wire shape of a vendor row, with dates as ISO strings. */
function mapVendor(row: VendorRow): Vendor {
  return {
    id: row.id,
    name: row.name,
    contactName: row.contactName,
    email: row.email,
    phone: row.phone,
    notes: row.notes,
    isActive: row.isActive,
    userId: row.userId,
    linkedMemberName: row.linkedMemberName,
    openWorkOrders: row.openWorkOrders,
    quotesAwaitingDecision: row.quotesAwaitingDecision,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * A quote row, with the amount kept as the decimal string Postgres returned.
 *
 * `numeric` arrives from `pg` as a string and leaves as one: converting it to a
 * JS number here would be the exact float rounding the column type exists to
 * avoid.
 */
function mapQuote(row: QuoteRow): VendorQuote {
  return {
    id: row.id,
    workOrderId: row.workOrderId,
    workOrderTitle: row.workOrderTitle,
    requestCode: row.requestCode,
    vendorId: row.vendorId,
    vendorName: row.vendorName,
    amount: row.amount,
    currency: 'EGP',
    status: asQuoteStatus(row.status),
    note: row.note,
    submittedAt: row.submittedAt?.toISOString() ?? null,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    decidedByName: row.decidedByName,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function asQuoteStatus(value: string): ReturnType<typeof quoteStatusOf> {
  return quoteStatusOf(value);
}

function quoteStatusOf(value: string): 'draft' | 'submitted' | 'approved' | 'rejected' {
  return value === 'submitted' || value === 'approved' || value === 'rejected' ? value : 'draft';
}

/**
 * The vendor record belonging to the caller's account, or `null`.
 *
 * The join goes through `organization_members.user_id` because `TenantScope`
 * carries the *membership*, and a firm is linked to the account behind it. Two
 * vendors on one account would be a data error the unique index already refuses.
 */
async function resolveVendorForCaller(
  tx: Transaction,
  scope: TenantScope,
): Promise<{ id: string; name: string } | null> {
  const [row] = await tx
    .select({ id: vendors.id, name: vendors.name })
    .from(vendors)
    .innerJoin(
      organizationMembers,
      and(
        eq(organizationMembers.userId, vendors.userId),
        eq(organizationMembers.tenantId, vendors.tenantId),
      ),
    )
    .where(
      and(
        eq(vendors.tenantId, scope.tenantId),
        eq(organizationMembers.id, scope.membershipId),
        isNull(vendors.deletedAt),
      ),
    )
    .limit(1);

  return row ?? null;
}

/** The caller's firm, or a refusal that explains what is missing. */
async function requireVendorForCaller(
  tx: Transaction,
  scope: TenantScope,
): Promise<{ id: string; name: string }> {
  const vendor = await resolveVendorForCaller(tx, scope);
  if (vendor !== null) return vendor;

  throw new AppError(
    'FORBIDDEN',
    403,
    'هذا الحساب غير مرتبط بمورّد في هذه المؤسسة. اطلب من مدير المؤسسة ربطه.',
    [{ path: 'userId', message: 'account is not linked to a vendor' }],
  );
}

/** A work order in this tenant, or a 404. */
async function requireWorkOrder(
  tx: Transaction,
  tenantId: string,
  workOrderId: string,
): Promise<{ id: string; status: string }> {
  const [row] = await tx
    .select({ id: workOrders.id, status: workOrders.status })
    .from(workOrders)
    .where(
      and(
        eq(workOrders.tenantId, tenantId),
        eq(workOrders.id, workOrderId),
        isNull(workOrders.deletedAt),
      ),
    );

  if (row === undefined) throw notFound('أمر العمل غير موجود.');
  return row;
}

/**
 * The membership behind an account, checked before it is written to a vendor row.
 *
 * Linking a vendor to a user id from another tenant would create a portal account
 * that resolves to nothing, so the check happens here rather than at sign-in.
 */
async function requireMemberForUser(
  tx: Transaction,
  tenantId: string,
  userId: string,
): Promise<void> {
  const [row] = await tx
    .select({ id: organizationMembers.id })
    .from(organizationMembers)
    .where(
      and(
        eq(organizationMembers.tenantId, tenantId),
        eq(organizationMembers.userId, userId),
        eq(organizationMembers.status, 'active'),
      ),
    );

  if (row === undefined) {
    throw notFound('لا يوجد عضو نشط بهذا الحساب في المؤسسة.');
  }
}

/** Turns a unique violation into the product error it means. */
function translateVendorError(error: unknown): unknown {
  if (isUniqueViolation(error)) {
    return new AppError('CONFLICT', 409, 'يوجد مورّد بهذا الاسم أو مرتبط بهذا الحساب بالفعل.', [
      { path: 'name', message: 'name or linked account already in use' },
    ]);
  }
  return error;
}
