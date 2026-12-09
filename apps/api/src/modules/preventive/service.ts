import {
  buildings,
  maintenanceCategories,
  maintenanceRequests,
  organizationMembers,
  preventiveRuns,
  preventiveSchedules,
  properties,
  units,
  users,
  withTenant,
  workOrders,
  type Database,
  type Transaction,
} from '@fixflow/db';
import { AppError, preventiveIntervalMs } from '@fixflow/shared';
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';

import { notFound } from '../../lib/tenant-rows.js';

import type { TenantScope } from '../../lib/tenant-scope.js';
import type {
  CreatePreventiveScheduleRequest,
  PreventiveRun,
  PreventiveSchedule,
  PreventiveScheduleDetailResponse,
  PreventiveScheduleListResponse,
  PreventiveScheduleResponse,
  UpdatePreventiveScheduleRequest,
} from '@fixflow/contracts';
import type { PermissionKey } from '@fixflow/shared';

/**
 * Preventive schedules (P10-T5).
 *
 * The module is deliberately thin: it owns *what* a schedule is and when it is
 * next due, and nothing about generating work. Generation is the worker's job
 * (`runPreventiveScan` in `@fixflow/db`), because it has to happen when nobody is
 * looking — and a control that only ran while somebody had the screen open would
 * be a cron job with extra steps.
 *
 * Three rules live here:
 *
 *  1. **The place has to exist and agree.** A unit must be inside the property the
 *     schedule names. A schedule pointing at a unit in another building would
 *     generate a work order that sends a technician to the wrong address.
 *  2. **Editing the cadence reschedules; editing the wording does not.** Changing
 *     `intervalDays` or `mode` recomputes `next_run_at` from *now*, so "every 7
 *     days" means from the moment the planner changed their mind rather than
 *     firing immediately because the old slot is past.
 *  3. **A version on every edit.** Two planners editing one schedule must not
 *     overwrite each other; the loser gets `409 STALE_VERSION` with the current
 *     version, the same contract the work-order screen uses.
 */
const scheduleSelection = {
  id: preventiveSchedules.id,
  title: preventiveSchedules.title,
  description: preventiveSchedules.description,
  propertyId: preventiveSchedules.propertyId,
  propertyName: properties.name,
  unitId: preventiveSchedules.unitId,
  unitLabel: units.label,
  assetId: preventiveSchedules.assetId,
  categoryId: preventiveSchedules.categoryId,
  categoryNameAr: maintenanceCategories.nameAr,
  categoryNameEn: maintenanceCategories.nameEn,
  mode: preventiveSchedules.mode,
  intervalDays: preventiveSchedules.intervalDays,
  nextRunAt: preventiveSchedules.nextRunAt,
  lastRunAt: preventiveSchedules.lastRunAt,
  isActive: preventiveSchedules.isActive,
  version: preventiveSchedules.version,
  createdByMemberId: preventiveSchedules.createdByMemberId,
  createdByName: users.name,
  createdAt: preventiveSchedules.createdAt,
  updatedAt: preventiveSchedules.updatedAt,
};

/** A row as the database returns it. */
interface ScheduleRow {
  id: string;
  title: string;
  description: string;
  propertyId: string;
  propertyName: string;
  unitId: string | null;
  unitLabel: string | null;
  assetId: string | null;
  categoryId: string | null;
  categoryNameAr: string | null;
  categoryNameEn: string | null;
  mode: string;
  intervalDays: number;
  nextRunAt: Date | null;
  lastRunAt: Date | null;
  isActive: boolean;
  version: number;
  createdByMemberId: string;
  createdByName: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** The newest generated cycle of one schedule. */
interface LastRunRow {
  scheduleId: string;
  requestId: string;
  requestCode: string;
  requestStatus: string;
  workOrderStatus: string;
  cycleDueAt: Date;
}

export interface PreventiveServiceOptions {
  db: Database;
  /** The clock, injected so a test can create "due tomorrow" deterministically. */
  now?: () => Date;
}

export class PreventiveService {
  private readonly db: Database;
  private readonly clock: () => Date;

  constructor(options: PreventiveServiceOptions) {
    this.db = options.db;
    this.clock = options.now ?? (() => new Date());
  }

  /** Every schedule in the tenant: active first, then by when they are due. */
  async list(scope: TenantScope): Promise<PreventiveScheduleListResponse> {
    this.require(scope, 'preventive.manage');

    return withTenant(this.db, scope.tenantId, async (tx) => {
      const rows = await this.selectSchedules(tx, scope.tenantId);
      const lastRuns = await this.lastRunsFor(
        tx,
        scope.tenantId,
        rows.map((row) => row.id),
      );

      return { data: rows.map((row) => mapSchedule(row, lastRuns.get(row.id) ?? null)) };
    });
  }

  /** One schedule with its cycle history. */
  async get(scope: TenantScope, scheduleId: string): Promise<PreventiveScheduleDetailResponse> {
    this.require(scope, 'preventive.manage');

    return withTenant(this.db, scope.tenantId, async (tx) => {
      const row = await this.findSchedule(tx, scope.tenantId, scheduleId);
      const lastRuns = await this.lastRunsFor(tx, scope.tenantId, [scheduleId]);

      const runs = await tx
        .select({
          id: preventiveRuns.id,
          cycleDueAt: preventiveRuns.cycleDueAt,
          requestId: preventiveRuns.requestId,
          requestCode: maintenanceRequests.code,
          requestStatus: maintenanceRequests.status,
          workOrderId: preventiveRuns.workOrderId,
          workOrderStatus: workOrders.status,
          createdAt: preventiveRuns.createdAt,
        })
        .from(preventiveRuns)
        .innerJoin(
          maintenanceRequests,
          and(
            eq(maintenanceRequests.id, preventiveRuns.requestId),
            eq(maintenanceRequests.tenantId, preventiveRuns.tenantId),
          ),
        )
        .innerJoin(
          workOrders,
          and(
            eq(workOrders.id, preventiveRuns.workOrderId),
            eq(workOrders.tenantId, preventiveRuns.tenantId),
          ),
        )
        .where(
          and(
            eq(preventiveRuns.tenantId, scope.tenantId),
            eq(preventiveRuns.scheduleId, scheduleId),
          ),
        )
        .orderBy(desc(preventiveRuns.cycleDueAt))
        .limit(20);

      return {
        schedule: mapSchedule(row, lastRuns.get(scheduleId) ?? null),
        runs: runs.map((run): PreventiveRun => ({
          id: run.id,
          cycleDueAt: run.cycleDueAt.toISOString(),
          requestId: run.requestId,
          requestCode: run.requestCode,
          requestStatus: run.requestStatus as PreventiveRun['requestStatus'],
          workOrderId: run.workOrderId,
          workOrderStatus: run.workOrderStatus as PreventiveRun['workOrderStatus'],
          createdAt: run.createdAt.toISOString(),
        })),
      };
    });
  }

  /**
   * Lays down a schedule.
   *
   * `startsAt` is the first slot. Without it, the first slot is one interval from
   * now — except for `from_completion`, which has no first slot at all: its
   * cadence begins when the first job finishes, so the column is null and the
   * screen says so.
   */
  async create(
    scope: TenantScope,
    input: CreatePreventiveScheduleRequest,
  ): Promise<PreventiveScheduleResponse> {
    this.require(scope, 'preventive.manage');

    const now = this.clock();

    return withTenant(this.db, scope.tenantId, async (tx) => {
      await this.requireProperty(tx, scope.tenantId, input.propertyId);
      if (input.unitId !== undefined) {
        await this.requireUnitOfProperty(tx, scope.tenantId, input.unitId, input.propertyId);
      }
      if (input.categoryId !== undefined) {
        await this.requireCategory(tx, scope.tenantId, input.categoryId);
      }

      /**
       * The first slot.
       *
       * A fixed interval without `startsAt` begins one interval from now; a
       * `from_completion` schedule begins **now** (or at `startsAt`), because the
       * first job is what starts its cadence — the null state only arrives after
       * that job has been generated and is waiting to finish.
       */
      const nextRunAt =
        input.startsAt !== undefined
          ? new Date(input.startsAt)
          : input.mode === 'from_completion'
            ? new Date(now.getTime())
            : new Date(now.getTime() + preventiveIntervalMs(input.intervalDays));

      const [created] = await tx
        .insert(preventiveSchedules)
        .values({
          tenantId: scope.tenantId,
          title: input.title,
          description: input.description,
          propertyId: input.propertyId,
          ...(input.unitId === undefined ? {} : { unitId: input.unitId }),
          ...(input.assetId === undefined ? {} : { assetId: input.assetId }),
          ...(input.categoryId === undefined ? {} : { categoryId: input.categoryId }),
          mode: input.mode,
          intervalDays: input.intervalDays,
          nextRunAt,
          createdByMemberId: scope.membershipId,
        })
        .returning({ id: preventiveSchedules.id });

      if (created === undefined) throw new Error('createSchedule: insert returned no row');

      const row = await this.findSchedule(tx, scope.tenantId, created.id);
      return { schedule: mapSchedule(row, null) };
    });
  }

  /**
   * Edits a schedule.
   *
   * A cadence change (interval or mode) recomputes the next slot from now: the old
   * slot belongs to a plan that no longer exists, and keeping it would fire the
   * new plan at the old plan's moment. Pausing keeps the slot it already had, so
   * resuming does not silently push the work out by a whole interval.
   */
  async update(
    scope: TenantScope,
    scheduleId: string,
    input: UpdatePreventiveScheduleRequest,
  ): Promise<PreventiveScheduleResponse> {
    this.require(scope, 'preventive.manage');

    const now = this.clock();

    return withTenant(this.db, scope.tenantId, async (tx) => {
      const existing = await this.findSchedule(tx, scope.tenantId, scheduleId);

      if (existing.version !== input.version) {
        throw new AppError('STALE_VERSION', 409, 'تم تعديل هذا الجدول من شخص آخر. حدّث الصفحة.', [
          { path: 'version', message: `the current version is ${existing.version}` },
        ]);
      }

      const mode = input.mode ?? existing.mode;
      const intervalDays = input.intervalDays ?? existing.intervalDays;
      const cadenceChanged = mode !== existing.mode || intervalDays !== existing.intervalDays;

      const nextRunAt = cadenceChanged
        ? mode === 'from_completion'
          ? null
          : intervalOrLater(now, intervalDays)
        : existing.nextRunAt;

      const updated = await tx
        .update(preventiveSchedules)
        .set({
          ...(input.title === undefined ? {} : { title: input.title }),
          ...(input.description === undefined ? {} : { description: input.description }),
          ...(input.mode === undefined ? {} : { mode: input.mode }),
          ...(input.intervalDays === undefined ? {} : { intervalDays: input.intervalDays }),
          ...(input.isActive === undefined ? {} : { isActive: input.isActive }),
          nextRunAt,
          version: existing.version + 1,
          updatedAt: now,
        })
        .where(
          and(
            eq(preventiveSchedules.tenantId, scope.tenantId),
            eq(preventiveSchedules.id, scheduleId),
            // Compare-and-set, not a pre-read: the worker's scan can advance
            // next_run_at between this read and this write.
            eq(preventiveSchedules.version, existing.version),
          ),
        )
        .returning({ id: preventiveSchedules.id });

      if (updated.length === 0) {
        throw new AppError('STALE_VERSION', 409, 'تم تعديل هذا الجدول من شخص آخر. حدّث الصفحة.', [
          { path: 'version', message: 'the schedule changed before this update was written' },
        ]);
      }

      const row = await this.findSchedule(tx, scope.tenantId, scheduleId);
      return { schedule: mapSchedule(row, null) };
    });
  }

  /**
   * Removes a schedule.
   *
   * Soft delete, and the runs stay: the requests they generated are real work with
   * a timeline, and the schedule is the answer to "where did this come from?".
   */
  async remove(scope: TenantScope, scheduleId: string): Promise<void> {
    this.require(scope, 'preventive.manage');
    const now = this.clock();

    await withTenant(this.db, scope.tenantId, async (tx) => {
      await this.findSchedule(tx, scope.tenantId, scheduleId);
      await tx
        .update(preventiveSchedules)
        .set({ deletedAt: now, isActive: false, updatedAt: now })
        .where(
          and(
            eq(preventiveSchedules.tenantId, scope.tenantId),
            eq(preventiveSchedules.id, scheduleId),
          ),
        );
    });
  }

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

  /** The tenant's schedules with their joined names, in a stable order. */
  private async selectSchedules(tx: Transaction, tenantId: string): Promise<ScheduleRow[]> {
    return tx
      .select(scheduleSelection)
      .from(preventiveSchedules)
      .innerJoin(
        properties,
        and(
          eq(properties.id, preventiveSchedules.propertyId),
          eq(properties.tenantId, preventiveSchedules.tenantId),
        ),
      )
      .leftJoin(
        units,
        and(
          eq(units.id, preventiveSchedules.unitId),
          eq(units.tenantId, preventiveSchedules.tenantId),
        ),
      )
      .leftJoin(
        maintenanceCategories,
        and(
          eq(maintenanceCategories.id, preventiveSchedules.categoryId),
          eq(maintenanceCategories.tenantId, preventiveSchedules.tenantId),
        ),
      )
      .innerJoin(
        organizationMembers,
        and(
          eq(organizationMembers.id, preventiveSchedules.createdByMemberId),
          eq(organizationMembers.tenantId, preventiveSchedules.tenantId),
        ),
      )
      .innerJoin(users, eq(users.id, organizationMembers.userId))
      .where(and(eq(preventiveSchedules.tenantId, tenantId), isNull(preventiveSchedules.deletedAt)))
      .orderBy(desc(preventiveSchedules.isActive), asc(preventiveSchedules.nextRunAt));
  }

  /**
   * The newest run of each schedule, in one query.
   *
   * One batched read rather than a correlated subquery per row: the screen shows a
   * page of schedules, and a page that costs one query per schedule is the N+1 the
   * request list already refused.
   */
  private async lastRunsFor(
    tx: Transaction,
    tenantId: string,
    scheduleIds: readonly string[],
  ): Promise<Map<string, LastRunRow>> {
    if (scheduleIds.length === 0) return new Map();

    const rows = await tx
      .select({
        scheduleId: preventiveRuns.scheduleId,
        requestId: preventiveRuns.requestId,
        requestCode: maintenanceRequests.code,
        requestStatus: maintenanceRequests.status,
        workOrderStatus: workOrders.status,
        cycleDueAt: preventiveRuns.cycleDueAt,
      })
      .from(preventiveRuns)
      .innerJoin(
        maintenanceRequests,
        and(
          eq(maintenanceRequests.id, preventiveRuns.requestId),
          eq(maintenanceRequests.tenantId, preventiveRuns.tenantId),
        ),
      )
      .innerJoin(
        workOrders,
        and(
          eq(workOrders.id, preventiveRuns.workOrderId),
          eq(workOrders.tenantId, preventiveRuns.tenantId),
        ),
      )
      .where(
        and(
          eq(preventiveRuns.tenantId, tenantId),
          inArray(preventiveRuns.scheduleId, [...scheduleIds]),
        ),
      )
      .orderBy(desc(preventiveRuns.cycleDueAt));

    const newest = new Map<string, LastRunRow>();
    for (const row of rows) {
      if (!newest.has(row.scheduleId)) newest.set(row.scheduleId, row);
    }
    return newest;
  }

  /** One schedule in this tenant, or a 404. */
  private async findSchedule(
    tx: Transaction,
    tenantId: string,
    scheduleId: string,
  ): Promise<ScheduleRow> {
    const rows = await this.selectSchedules(tx, tenantId);
    const row = rows.find((candidate) => candidate.id === scheduleId);
    if (row === undefined) throw notFound('جدول الصيانة غير موجود.');
    return row;
  }

  /** The property must exist, deleted ones included in the "gone" answer. */
  private async requireProperty(tx: Transaction, tenantId: string, propertyId: string) {
    const [row] = await tx
      .select({ id: properties.id })
      .from(properties)
      .where(
        and(
          eq(properties.tenantId, tenantId),
          eq(properties.id, propertyId),
          isNull(properties.deletedAt),
        ),
      );

    if (row === undefined) throw notFound('العقار غير موجود.');
  }

  /**
   * The unit must exist **and sit under this property**.
   *
   * `units` has no `property_id`; the relationship runs through `buildings`, and a
   * schedule that points at a unit in another building would send a technician to
   * the wrong address every cycle.
   */
  private async requireUnitOfProperty(
    tx: Transaction,
    tenantId: string,
    unitId: string,
    propertyId: string,
  ) {
    const [row] = await tx
      .select({ id: units.id, buildingPropertyId: buildings.propertyId })
      .from(units)
      .innerJoin(
        buildings,
        and(eq(buildings.id, units.buildingId), eq(buildings.tenantId, units.tenantId)),
      )
      .where(and(eq(units.tenantId, tenantId), eq(units.id, unitId)));

    if (row === undefined) throw notFound('الوحدة غير موجودة.');
    if (row.buildingPropertyId !== propertyId) {
      throw new AppError('VALIDATION_ERROR', 400, 'الوحدة لا تنتمي إلى هذا العقار.', [
        { path: 'unitId', message: 'the unit belongs to another property' },
      ]);
    }
  }

  private async requireCategory(tx: Transaction, tenantId: string, categoryId: string) {
    const [row] = await tx
      .select({ id: maintenanceCategories.id })
      .from(maintenanceCategories)
      .where(
        and(eq(maintenanceCategories.tenantId, tenantId), eq(maintenanceCategories.id, categoryId)),
      );

    if (row === undefined) throw notFound('التصنيف غير موجود.');
  }

  private require(scope: TenantScope, permission: PermissionKey): void {
    if (scope.permissions.has(permission)) return;
    throw new AppError('FORBIDDEN', 403, 'لا تملك الصلاحية اللازمة لهذا الإجراء.');
  }
}

/** One interval from now — the first slot of a new fixed-interval schedule. */
function intervalOrLater(now: Date, intervalDays: number): Date {
  return new Date(now.getTime() + preventiveIntervalMs(intervalDays));
}

/** The wire shape, with dates as ISO strings and `lastRun` null when never run. */
function mapSchedule(row: ScheduleRow, lastRun: LastRunRow | null): PreventiveSchedule {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    propertyId: row.propertyId,
    propertyName: row.propertyName,
    unitId: row.unitId,
    unitLabel: row.unitLabel,
    assetId: row.assetId,
    categoryId: row.categoryId,
    categoryNameAr: row.categoryNameAr,
    categoryNameEn: row.categoryNameEn,
    mode: row.mode as PreventiveSchedule['mode'],
    intervalDays: row.intervalDays,
    nextRunAt: row.nextRunAt?.toISOString() ?? null,
    lastRunAt: row.lastRunAt?.toISOString() ?? null,
    isActive: row.isActive,
    version: row.version,
    createdByMemberId: row.createdByMemberId,
    createdByName: row.createdByName,
    lastRun:
      lastRun === null
        ? null
        : {
            requestId: lastRun.requestId,
            requestCode: lastRun.requestCode,
            requestStatus: lastRun.requestStatus as NonNullable<
              PreventiveSchedule['lastRun']
            >['requestStatus'],
            workOrderStatus: lastRun.workOrderStatus as NonNullable<
              PreventiveSchedule['lastRun']
            >['workOrderStatus'],
            cycleDueAt: lastRun.cycleDueAt.toISOString(),
          },
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
