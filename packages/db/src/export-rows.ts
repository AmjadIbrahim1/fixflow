import { and, desc, eq, gte, ilike, inArray, isNull, lte, or, sql, type SQL } from 'drizzle-orm';

import { maintenanceCategories } from './schema/categories.js';
import { organizationMembers } from './schema/memberships.js';
import { properties, units } from './schema/properties.js';
import { maintenanceRequests } from './schema/requests.js';
import { users } from './schema/users.js';
import { workOrderAssignments, workOrders } from './schema/work-orders.js';
import { withTenant, type Database } from './tenant.js';

/**
 * Reading rows for an export (P9-T3).
 *
 * An export is not a list with a bigger limit — it is the same **visibility rule**
 * as the list, applied to every row, plus a cap. That is why the scope is decided
 * in `buildExportFilters` and not left to each caller: a resident who exports the
 * queue must get their own rows, and the mistake that produces a leak is a second
 * implementation of "which rows may I see" that forgets one of the conditions.
 *
 * ## Why keyset, not offset
 *
 * The read is batched so a hundred thousand rows are never in memory at once, and
 * `OFFSET n` gets slower the deeper it goes while a concurrent insert makes a row
 * appear twice or not at all. The cursor is the same `(created_at, id)` pair the
 * queue paginates by, so the export and the screen agree on order.
 */

/** How many rows one statement returns; the exporter loops over batches. */
export const EXPORT_BATCH_SIZE = 1_000;

/** What the caller may export. */
export const EXPORT_RESOURCES = ['requests', 'work-orders'] as const;
export type ExportResource = (typeof EXPORT_RESOURCES)[number];

/**
 * The visibility the caller has already been granted.
 *
 * `seesEverything` carries the *decision* (the permission was checked and the
 * list's `mine` flag applied), so this module never reads a permission string
 * itself and cannot disagree with the list about who sees what.
 */
export interface ExportScope {
  tenantId: string;
  membershipId: string;
  seesEverything: boolean;
}

/**
 * The filters an export shares with the queue.
 *
 * Narrower than `requestListQuerySchema` on purpose: cursor and page size belong to
 * the exporter, and every field here has a column in the CSV header. A filter with
 * nowhere to go would be silently ignored, which reads as a working export of the
 * wrong rows.
 */
export interface ExportFilters {
  status?: string | undefined;
  priority?: string | undefined;
  categoryId?: string | undefined;
  unitId?: string | undefined;
  propertyId?: string | undefined;
  requesterId?: string | undefined;
  /** `true` narrows a staff caller to their own rows, exactly as the queue does. */
  mine?: boolean | undefined;
  q?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
}

/** The resolved visibility, which is the part a test should assert directly. */
export interface ResolvedExportFilters extends Omit<ExportFilters, 'mine'> {
  /** Non-null when the caller may only export their own rows. */
  scopeToMember: string | null;
}

/**
 * Turns the caller's scope and query into the two facts the SQL needs.
 *
 * The order is the security rule: `!seesEverything || mine` scopes to the caller.
 * A resident's `requesterId` filter is therefore **dropped** — asking for somebody
 * else's rows must not widen what they may see — while a staff caller's is kept.
 * That asymmetry is why `requesterId` is copied only when the caller already sees
 * the whole tenant.
 */
export function buildExportFilters(
  scope: ExportScope,
  filters: ExportFilters,
): ResolvedExportFilters {
  const scopeToMember = !scope.seesEverything || filters.mine === true ? scope.membershipId : null;
  const trimmed = filters.q?.trim();

  return {
    scopeToMember,
    ...(filters.status === undefined ? {} : { status: filters.status }),
    ...(filters.priority === undefined ? {} : { priority: filters.priority }),
    ...(filters.categoryId === undefined ? {} : { categoryId: filters.categoryId }),
    ...(filters.unitId === undefined ? {} : { unitId: filters.unitId }),
    ...(filters.propertyId === undefined ? {} : { propertyId: filters.propertyId }),
    ...(filters.requesterId === undefined || scopeToMember !== null
      ? {}
      : { requesterId: filters.requesterId }),
    ...(trimmed === undefined || trimmed === '' ? {} : { q: trimmed }),
    ...(filters.from === undefined ? {} : { from: filters.from }),
    ...(filters.to === undefined ? {} : { to: filters.to }),
  };
}

/** One row of the request export, already flat for a CSV. */
export interface RequestExportRow {
  id: string;
  code: string;
  title: string;
  description: string;
  status: string;
  priority: string;
  /** Both names: the export is opened by Arabic and English speakers alike. */
  categoryNameAr: string | null;
  categoryNameEn: string | null;
  propertyName: string | null;
  unitLabel: string | null;
  requesterName: string;
  createdAt: Date;
  updatedAt: Date;
  closedAt: Date | null;
}

/** One row of the work-order export, already flat for a CSV. */ export interface WorkOrderExportRow {
  id: string;
  requestCode: string;
  requestTitle: string;
  title: string;
  status: string;
  /** Live assignees as one `name`-joined string; `null` when nobody is assigned. */
  assignees: string | null;
  scheduledAt: Date | null;
  startedAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
}

/**
 * The total number of work-order rows an export would contain.
 *
 * Counts through the same visibility predicate as the batch — the live-assignment
 * `exists` for a scoped caller — so a technician's count and their file agree. A
 * count that used the tenant-wide query would tell a resident their export has
 * ninety rows and then hand them one.
 */
export async function countWorkOrderExport(
  db: Database,
  scope: ExportScope,
  filters: ResolvedExportFilters,
): Promise<number> {
  return withTenant(db, scope.tenantId, async (tx) => {
    const clauses: SQL[] = [isNull(workOrders.deletedAt)];
    if (filters.status !== undefined) clauses.push(eq(workOrders.status, filters.status));
    if (filters.scopeToMember !== null) {
      clauses.push(
        sql`exists (
          select 1 from ${workOrderAssignments} a
           where a.tenant_id = ${workOrders.tenantId}
             and a.work_order_id = ${workOrders.id}
             and a.member_id = ${filters.scopeToMember}
             and a.unassigned_at is null
        )`,
      );
    }

    const [row] = await tx
      .select({ total: sql<number>`count(*)::int` })
      .from(workOrders)
      .where(and(eq(workOrders.tenantId, scope.tenantId), ...clauses));

    return row?.total ?? 0;
  });
}

/**
 * Rebuilds the resolved filters from what a job payload carries.
 *
 * The producer stored the **decision** (`scopeToMember`) rather than the
 * permission it came from, so this is a copy, not a second derivation: a job cannot
 * be edited to widen what the caller could see, because there is no permission
 * string here to re-read and disagree with the API about.
 */
export function resolvedExportFilters(
  scopeToMember: string | null,
  filters: ExportFilters,
): ResolvedExportFilters {
  return {
    scopeToMember,
    ...(filters.status === undefined ? {} : { status: filters.status }),
    ...(filters.priority === undefined ? {} : { priority: filters.priority }),
    ...(filters.categoryId === undefined ? {} : { categoryId: filters.categoryId }),
    ...(filters.unitId === undefined ? {} : { unitId: filters.unitId }),
    ...(filters.propertyId === undefined ? {} : { propertyId: filters.propertyId }),
    ...(filters.requesterId === undefined ? {} : { requesterId: filters.requesterId }),
    ...(filters.q === undefined || filters.q.trim() === '' ? {} : { q: filters.q.trim() }),
    ...(filters.from === undefined ? {} : { from: filters.from }),
    ...(filters.to === undefined ? {} : { to: filters.to }),
  };
}

/** The cursor: the last row's sort key, so the next batch starts after it. */
export interface ExportCursor {
  createdAt: Date;
  id: string;
}

export function encodeExportCursor(createdAt: Date, id: string): string {
  return Buffer.from(JSON.stringify({ t: createdAt.toISOString(), i: id }), 'utf8').toString(
    'base64url',
  );
}

/**
 * Parses a cursor, refusing anything it did not produce.
 *
 * A malformed cursor must not fall back to "the first page": a 120 000-row tenant
 * would loop forever over the same first thousand rows and never finish, while
 * looking like it was working. Failing is the honest answer.
 */
export function decodeExportCursor(value: string): ExportCursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
  } catch {
    throw new Error('invalid export cursor');
  }

  const candidate = parsed as { t?: unknown; i?: unknown };
  if (typeof candidate.t !== 'string' || typeof candidate.i !== 'string') {
    throw new Error('invalid export cursor');
  }

  const createdAt = new Date(candidate.t);
  if (Number.isNaN(createdAt.getTime())) throw new Error('invalid export cursor');

  return { createdAt, id: candidate.i };
}

/**
 * The keyset boundary, expressed once for both resources.
 *
 * The sort is `created_at DESC, id DESC`, so "the next page" is the row tuple
 * strictly less than the cursor's. Written as SQL because the tuple comparison is
 * what keeps the statement on the index; two `OR`ed pairs would be equivalent and
 * slower.
 */
function afterCursor(createdAt: SQL | unknown, id: SQL | unknown, cursor: ExportCursor): SQL {
  return sql`(${createdAt}, ${id}) < (${cursor.createdAt}, ${cursor.id}::uuid)`;
}

/** Applies the shared filters to a `maintenance_requests` query. */
function requestFilters(filters: ResolvedExportFilters): SQL[] {
  const clauses: SQL[] = [isNull(maintenanceRequests.deletedAt)];

  if (filters.scopeToMember !== null) {
    clauses.push(eq(maintenanceRequests.requesterMemberId, filters.scopeToMember));
  }
  if (filters.requesterId !== undefined) {
    clauses.push(eq(maintenanceRequests.requesterMemberId, filters.requesterId));
  }
  if (filters.status !== undefined) clauses.push(eq(maintenanceRequests.status, filters.status));
  if (filters.priority !== undefined) {
    clauses.push(eq(maintenanceRequests.priority, filters.priority));
  }
  if (filters.categoryId !== undefined) {
    clauses.push(eq(maintenanceRequests.categoryId, filters.categoryId));
  }
  if (filters.unitId !== undefined) clauses.push(eq(maintenanceRequests.unitId, filters.unitId));
  if (filters.propertyId !== undefined) {
    clauses.push(eq(maintenanceRequests.propertyId, filters.propertyId));
  }
  if (filters.from !== undefined) {
    clauses.push(gte(maintenanceRequests.createdAt, new Date(filters.from)));
  }
  if (filters.to !== undefined) {
    clauses.push(lte(maintenanceRequests.createdAt, new Date(filters.to)));
  }
  if (filters.q !== undefined) {
    const needle = `%${filters.q}%`;
    const search = or(
      ilike(maintenanceRequests.code, needle),
      ilike(maintenanceRequests.title, needle),
      ilike(maintenanceRequests.description, needle),
    );
    if (search !== undefined) clauses.push(search);
  }

  return clauses;
}

/** Builds the request query's `where` for a count or a batch. */
function requestWhere(
  tenantId: string,
  filters: ResolvedExportFilters,
  cursor: ExportCursor | null,
): SQL {
  const clauses = requestFilters(filters);
  if (cursor !== null) {
    clauses.push(afterCursor(maintenanceRequests.createdAt, maintenanceRequests.id, cursor));
  }
  return and(eq(maintenanceRequests.tenantId, tenantId), ...clauses) as SQL;
}

/**
 * The total number of rows an export would contain.
 *
 * Used *before* streaming so an over-cap export answers `413` rather than starting
 * a download it cannot finish. A row inserted after this count can still change
 * the answer, which is why the row loop enforces the cap a second time — the count
 * protects the caller from waiting, the loop protects the server from lying.
 */
export async function countRequestExport(
  db: Database,
  scope: ExportScope,
  filters: ResolvedExportFilters,
): Promise<number> {
  return withTenant(db, scope.tenantId, async (tx) => {
    const [row] = await tx
      .select({ total: sql<number>`count(*)::int` })
      .from(maintenanceRequests)
      .where(requestWhere(scope.tenantId, filters, null));

    return row?.total ?? 0;
  });
}

/**
 * One batch of request rows, newest first.
 *
 * `limit + 1` is read so the caller can tell "there is another batch" without a
 * second count query; the extra row is dropped from the batch it returns.
 */
export async function readRequestExportBatch(
  db: Database,
  scope: ExportScope,
  filters: ResolvedExportFilters,
  cursor: ExportCursor | null,
  limit: number = EXPORT_BATCH_SIZE,
): Promise<{ rows: RequestExportRow[]; hasMore: boolean }> {
  /**
   * The joins are the export's only joins: the requester's name, and the category,
   * property and unit labels a reader needs to locate the complaint. All three are
   * **left** joins because each is nullable on the request — an emergency request
   * may name a property and no unit, and an inner join would silently drop it.
   */
  return withTenant(db, scope.tenantId, async (tx) => {
    const rows = await tx
      .select({
        id: maintenanceRequests.id,
        code: maintenanceRequests.code,
        title: maintenanceRequests.title,
        description: maintenanceRequests.description,
        status: maintenanceRequests.status,
        priority: maintenanceRequests.priority,
        categoryNameAr: maintenanceCategories.nameAr,
        categoryNameEn: maintenanceCategories.nameEn,
        propertyName: properties.name,
        unitLabel: units.label,
        requesterName: users.name,
        createdAt: maintenanceRequests.createdAt,
        updatedAt: maintenanceRequests.updatedAt,
        closedAt: maintenanceRequests.closedAt,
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
      .leftJoin(
        maintenanceCategories,
        and(
          eq(maintenanceCategories.id, maintenanceRequests.categoryId),
          eq(maintenanceCategories.tenantId, maintenanceRequests.tenantId),
        ),
      )
      .leftJoin(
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
      .where(requestWhere(scope.tenantId, filters, cursor))
      .orderBy(desc(maintenanceRequests.createdAt), desc(maintenanceRequests.id))
      .limit(limit + 1);

    return { rows: rows.slice(0, limit), hasMore: rows.length > limit };
  });
}

/** The work orders a caller may export, as a tenant-scoped id set. */
async function visibleWorkOrderIds(
  db: Database,
  scope: ExportScope,
  filters: ResolvedExportFilters,
  cursor: ExportCursor | null,
  limit: number,
): Promise<{ ids: string[]; hasMore: boolean }> {
  return withTenant(db, scope.tenantId, async (tx) => {
    const clauses: SQL[] = [isNull(workOrders.deletedAt)];
    if (filters.status !== undefined) clauses.push(eq(workOrders.status, filters.status));

    /**
     * A caller scoped to their own work sees only orders with a **live**
     * assignment to them. `unassigned_at is null` is the same predicate the
     * technician's queue uses, so an order they were removed from disappears from
     * both.
     */
    if (filters.scopeToMember !== null) {
      clauses.push(
        sql`exists (
          select 1 from ${workOrderAssignments} a
           where a.tenant_id = ${workOrders.tenantId}
             and a.work_order_id = ${workOrders.id}
             and a.member_id = ${filters.scopeToMember}
             and a.unassigned_at is null
        )`,
      );
    }

    if (cursor !== null) {
      clauses.push(afterCursor(workOrders.createdAt, workOrders.id, cursor));
    }

    const rows = await tx
      .select({ id: workOrders.id })
      .from(workOrders)
      .where(and(eq(workOrders.tenantId, scope.tenantId), ...clauses))
      .orderBy(desc(workOrders.createdAt), desc(workOrders.id))
      .limit(limit + 1);

    return { ids: rows.slice(0, limit).map((row) => row.id), hasMore: rows.length > limit };
  });
}

/**
 * One batch of work orders, newest first.
 *
 * Assignees are aggregated in SQL rather than joined per row: an order with a lead
 * and a helper is **one** export row, not two, and a plain join would duplicate it
 * — the same reason the queue groups assignments rather than listing them.
 */
export async function readWorkOrderExportBatch(
  db: Database,
  scope: ExportScope,
  filters: ResolvedExportFilters,
  cursor: ExportCursor | null,
  limit: number = EXPORT_BATCH_SIZE,
): Promise<{ rows: WorkOrderExportRow[]; hasMore: boolean }> {
  const { ids, hasMore } = await visibleWorkOrderIds(db, scope, filters, cursor, limit);
  if (ids.length === 0) return { rows: [], hasMore: false };

  return withTenant(db, scope.tenantId, async (tx) => {
    const rows = await tx
      .select({
        id: workOrders.id,
        requestCode: maintenanceRequests.code,
        requestTitle: maintenanceRequests.title,
        title: workOrders.title,
        status: workOrders.status,
        scheduledAt: workOrders.scheduledAt,
        startedAt: workOrders.startedAt,
        completedAt: workOrders.completedAt,
        createdAt: workOrders.createdAt,
      })
      .from(workOrders)
      .innerJoin(
        maintenanceRequests,
        and(
          eq(maintenanceRequests.id, workOrders.requestId),
          eq(maintenanceRequests.tenantId, workOrders.tenantId),
        ),
      )
      .where(and(eq(workOrders.tenantId, scope.tenantId), inArray(workOrders.id, ids)))
      .orderBy(desc(workOrders.createdAt), desc(workOrders.id));

    /**
     * One extra query for the names, keyed on the batch: a correlated subquery per
     * row would be a query plan that grows with the page, and this is at most one
     * thousand ids.
     */
    const assignments = await tx
      .select({
        workOrderId: workOrderAssignments.workOrderId,
        name: users.name,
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
          inArray(workOrderAssignments.workOrderId, ids),
          isNull(workOrderAssignments.unassignedAt),
        ),
      );

    const namesByOrder = new Map<string, string[]>();
    for (const assignment of assignments) {
      const list = namesByOrder.get(assignment.workOrderId) ?? [];
      list.push(assignment.name);
      namesByOrder.set(assignment.workOrderId, list);
    }

    return {
      rows: rows.map((row) => ({
        ...row,
        assignees: namesByOrder.get(row.id)?.join(' · ') ?? null,
      })),
      hasMore,
    };
  });
}
