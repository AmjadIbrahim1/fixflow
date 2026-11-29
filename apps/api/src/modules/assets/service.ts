import {
  assets,
  buildings,
  maintenanceRequests,
  units,
  withTenant,
  type Database,
  type Transaction,
} from '@fixflow/db';
import { AppError, can } from '@fixflow/shared';
import { and, desc, eq, ilike, isNull, or, sql } from 'drizzle-orm';

import { DEFAULT_PAGE_SIZE, decodeCursor, paginate } from '../../lib/cursor.js';
import { conflictOn, notFound, requirePropertyInTenant } from '../../lib/tenant-rows.js';
import { isStaff } from '../maintenance/activity.js';

import type { TenantScope } from '../../lib/tenant-scope.js';
import type {
  AssetDetailResponse,
  AssetListQuery,
  AssetListResponse,
  AssetSummary,
  CreateAssetRequest,
  UpdateAssetRequest,
} from '@fixflow/contracts';
import type { SQL } from 'drizzle-orm';

/**
 * Assets: the things that get maintained (P4-T3).
 *
 * The one rule this module owns that no constraint enforces is that an asset's
 * unit must belong to the asset's property. A composite foreign key cannot say
 * that — it would need `units` to duplicate `property_id` — so the check lives
 * here, in one helper, and the failure names `unitId` rather than "invalid input".
 *
 * `retired` and `deleted` are two different states, and both exist on purpose:
 * retiring says "this lift is out of service and must not be offered when opening
 * new work", while deleting says "this row was a mistake". A retired asset stays
 * on every history it appears in (edgeCases E37); a deleted one disappears from
 * lists but keeps its row so references still resolve.
 */
export interface AssetServiceOptions {
  db: Database;
}

/** How many past requests an asset page shows before sending the reader to the request list. */
const HISTORY_LIMIT = 20;

export class AssetService {
  private readonly db: Database;

  constructor(options: AssetServiceOptions) {
    this.db = options.db;
  }

  /** Lists assets, newest first, with the filters a picker or an inventory needs. */
  async listAssets(scope: TenantScope, query: AssetListQuery): Promise<AssetListResponse> {
    const includeDeleted = query.includeDeleted === true;
    if (includeDeleted && !can(scope.permissions, 'asset.manage')) {
      throw new AppError('FORBIDDEN', 403, 'لا تملك صلاحية عرض العناصر المحذوفة.');
    }

    const limit = query.limit ?? DEFAULT_PAGE_SIZE;
    const cursor = query.cursor === undefined ? null : decodeCursor(query.cursor);

    const filters: SQL[] = [];
    if (!includeDeleted) filters.push(isNull(assets.deletedAt));
    if (query.propertyId !== undefined) filters.push(eq(assets.propertyId, query.propertyId));
    if (query.unitId !== undefined) filters.push(eq(assets.unitId, query.unitId));
    if (query.status !== undefined) filters.push(eq(assets.status, query.status));
    if (query.q !== undefined) {
      const needle = `%${query.q}%`;
      const search = or(
        ilike(assets.name, needle),
        ilike(assets.serial, needle),
        ilike(assets.category, needle),
      );
      if (search !== undefined) filters.push(search);
    }
    if (cursor !== null) {
      filters.push(
        sql`(${assets.createdAt}, ${assets.id}) < (${new Date(cursor.t)}, ${cursor.i}::uuid)`,
      );
    }

    const rows = await withTenant(this.db, scope.tenantId, (tx) =>
      tx
        .select()
        .from(assets)
        .where(and(eq(assets.tenantId, scope.tenantId), ...filters))
        .orderBy(desc(assets.createdAt), desc(assets.id))
        .limit(limit + 1),
    );

    return paginate(rows, limit, mapAsset);
  }

  async createAsset(scope: TenantScope, input: CreateAssetRequest): Promise<AssetSummary> {
    try {
      const created = await withTenant(this.db, scope.tenantId, async (tx) => {
        await requirePropertyInTenant(tx, scope.tenantId, input.propertyId);
        if (input.unitId !== undefined) {
          await requireUnitOfProperty(tx, scope.tenantId, input.unitId, input.propertyId);
        }

        const [row] = await tx
          .insert(assets)
          .values({
            tenantId: scope.tenantId,
            propertyId: input.propertyId,
            ...(input.unitId !== undefined ? { unitId: input.unitId } : {}),
            category: input.category,
            name: input.name,
            ...(input.serial !== undefined ? { serial: input.serial } : {}),
            ...(input.installedAt !== undefined
              ? { installedAt: new Date(input.installedAt) }
              : {}),
          })
          .returning();
        if (!row) throw new Error('createAsset: insert returned no row');
        return row;
      });
      return mapAsset(created);
    } catch (error) {
      throw conflictOn(error, 'serial', 'هذا الرقم التسلسلي مستخدم بالفعل.');
    }
  }

  /**
   * One asset and its maintenance history.
   *
   * The history is the newest `HISTORY_LIMIT` requests filed against this asset,
   * all statuses included: a cancelled request is still part of what happened to the
   * lift, and hiding it would make the record agree with the queue rather than with
   * reality (edgeCases E37). The avatar of this list is "why does this keep breaking",
   * so it is deliberately bounded — the full record is the request list filtered by
   * `assetId`, which pages.
   */
  async getAsset(scope: TenantScope, assetId: string): Promise<AssetDetailResponse> {
    const rows = await withTenant(this.db, scope.tenantId, async (tx) => {
      const asset = await requireAsset(tx, scope.tenantId, assetId);
      // History is a list of *other people's* requests, and this route needs no
      // permission. Staff see the asset's whole past; everybody else sees only what
      // they filed themselves — the same rule the request module applies, so a
      // resident cannot read a neighbour's complaint titles by opening an asset.
      const history = await tx
        .select({
          requestId: maintenanceRequests.id,
          title: maintenanceRequests.title,
          status: maintenanceRequests.status,
          createdAt: maintenanceRequests.createdAt,
        })
        .from(maintenanceRequests)
        .where(
          and(
            eq(maintenanceRequests.tenantId, scope.tenantId),
            eq(maintenanceRequests.assetId, assetId),
            ...(isStaff(scope.permissions)
              ? []
              : [eq(maintenanceRequests.requesterMemberId, scope.membershipId)]),
          ),
        )
        .orderBy(desc(maintenanceRequests.createdAt), desc(maintenanceRequests.id))
        .limit(HISTORY_LIMIT);

      return { asset: mapAsset(asset), history };
    });

    return {
      asset: rows.asset,
      history: rows.history.map((entry) => ({
        requestId: entry.requestId,
        title: entry.title,
        status: entry.status,
        createdAt: entry.createdAt.toISOString(),
      })),
    };
  }

  async updateAsset(
    scope: TenantScope,
    assetId: string,
    input: UpdateAssetRequest,
  ): Promise<AssetSummary> {
    try {
      const updated = await withTenant(this.db, scope.tenantId, async (tx) => {
        const existing = await requireAsset(tx, scope.tenantId, assetId);

        // Moving an asset to another unit (or back to the property) re-runs the
        // same invariant: the target unit must be inside this property.
        if (input.unitId !== undefined && input.unitId !== null) {
          await requireUnitOfProperty(tx, scope.tenantId, input.unitId, existing.propertyId);
        }

        const [row] = await tx
          .update(assets)
          .set({
            ...(input.category !== undefined ? { category: input.category } : {}),
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.serial !== undefined ? { serial: input.serial } : {}),
            ...(input.installedAt !== undefined
              ? { installedAt: input.installedAt === null ? null : new Date(input.installedAt) }
              : {}),
            ...(input.unitId !== undefined ? { unitId: input.unitId } : {}),
            updatedAt: new Date(),
          })
          .where(and(eq(assets.tenantId, scope.tenantId), eq(assets.id, assetId)))
          .returning();
        if (!row) throw notFound('الأصل غير موجود.');
        return row;
      });
      return mapAsset(updated);
    } catch (error) {
      throw conflictOn(error, 'serial', 'هذا الرقم التسلسلي مستخدم بالفعل.');
    }
  }

  /**
   * Takes an asset out of service.
   *
   * Refused when it is already retired (`409 ILLEGAL_TRANSITION`) rather than
   * answering 200 twice: two people pressing "retire" in different tabs should
   * learn that the second press changed nothing, and an idempotent 200 would hide
   * that the asset was already out of service when they looked.
   */
  async retireAsset(scope: TenantScope, assetId: string): Promise<AssetSummary> {
    const retired = await withTenant(this.db, scope.tenantId, async (tx) => {
      const existing = await requireAsset(tx, scope.tenantId, assetId);
      if (existing.status === 'retired') {
        throw new AppError('ILLEGAL_TRANSITION', 409, 'هذا الأصل خارج الخدمة بالفعل.');
      }

      const [row] = await tx
        .update(assets)
        .set({ status: 'retired', updatedAt: new Date() })
        .where(and(eq(assets.tenantId, scope.tenantId), eq(assets.id, assetId)))
        .returning();
      if (!row) throw notFound('الأصل غير موجود.');
      return row;
    });
    return mapAsset(retired);
  }

  async deleteAsset(scope: TenantScope, assetId: string): Promise<void> {
    await withTenant(this.db, scope.tenantId, async (tx) => {
      const now = new Date();
      const [row] = await tx
        .update(assets)
        .set({ deletedAt: now, updatedAt: now })
        .where(
          and(
            eq(assets.tenantId, scope.tenantId),
            eq(assets.id, assetId),
            isNull(assets.deletedAt),
          ),
        )
        .returning({ id: assets.id });
      if (!row) throw notFound('الأصل غير موجود أو محذوف بالفعل.');
    });
  }
}

// -----------------------------------------------------------------------------
// Queries the service shares between methods
// -----------------------------------------------------------------------------

/**
 * Asserts that a unit is live, in this tenant, and inside the given property.
 *
 * Two different answers, deliberately: a unit that is not in this tenant is a
 * `404` (it does not exist as far as this caller is concerned), while a unit that
 * is in the tenant but in another property is a `400` naming `unitId` — the
 * caller made a mistake with two ids they both legitimately hold.
 */
async function requireUnitOfProperty(
  tx: Transaction,
  tenantId: string,
  unitId: string,
  propertyId: string,
) {
  const [row] = await tx
    .select({ id: units.id, propertyId: buildings.propertyId })
    .from(units)
    .innerJoin(buildings, and(eq(buildings.id, units.buildingId), eq(buildings.tenantId, tenantId)))
    .where(and(eq(units.tenantId, tenantId), eq(units.id, unitId), isNull(units.deletedAt)));

  if (!row) throw notFound('الوحدة غير موجودة.');
  if (row.propertyId !== propertyId) {
    throw new AppError('VALIDATION_ERROR', 400, 'الوحدة لا تنتمي إلى هذا العقار.', [
      { path: 'unitId', message: 'unit does not belong to this property' },
    ]);
  }
  return row;
}

async function requireAsset(tx: Transaction, tenantId: string, assetId: string) {
  const [row] = await tx
    .select()
    .from(assets)
    .where(and(eq(assets.tenantId, tenantId), eq(assets.id, assetId), isNull(assets.deletedAt)));
  if (!row) throw notFound('الأصل غير موجود.');
  return row;
}

// -----------------------------------------------------------------------------
// Mapping and error translation
// -----------------------------------------------------------------------------

function mapAsset(row: typeof assets.$inferSelect): AssetSummary {
  return {
    id: row.id,
    propertyId: row.propertyId,
    unitId: row.unitId,
    category: row.category,
    name: row.name,
    serial: row.serial,
    installedAt: row.installedAt?.toISOString() ?? null,
    status: row.status as AssetSummary['status'],
    deletedAt: row.deletedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}
