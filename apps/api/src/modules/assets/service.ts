import {
  assets,
  buildings,
  properties,
  units,
  withTenant,
  type Database,
  type Transaction,
} from '@fixflow/db';
import { AppError } from '@fixflow/shared';
import { and, desc, eq, ilike, isNull, or, sql } from 'drizzle-orm';

import { decodeCursor, encodeCursor, type TenantScope } from '../../lib/cursor.js';
import { isUniqueViolation } from '../../lib/pg-errors.js';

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

const DEFAULT_LIMIT = 25;

export class AssetService {
  private readonly db: Database;

  constructor(options: AssetServiceOptions) {
    this.db = options.db;
  }

  /** Lists assets, newest first, with the filters a picker or an inventory needs. */
  async listAssets(scope: TenantScope, query: AssetListQuery): Promise<AssetListResponse> {
    const includeDeleted = query.includeDeleted === true;
    if (includeDeleted && !scope.permissions.has('asset.manage')) {
      throw new AppError('FORBIDDEN', 403, 'لا تملك صلاحية عرض العناصر المحذوفة.');
    }

    const limit = query.limit ?? DEFAULT_LIMIT;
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

    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      data: page.map(mapAsset),
      nextCursor:
        rows.length > limit && last !== undefined
          ? encodeCursor({ t: last.createdAt.toISOString(), i: last.id })
          : null,
    };
  }

  async createAsset(scope: TenantScope, input: CreateAssetRequest): Promise<AssetSummary> {
    try {
      const created = await withTenant(this.db, scope.tenantId, async (tx) => {
        await requireProperty(tx, scope.tenantId, input.propertyId);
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
      throw translateAssetError(error);
    }
  }

  /**
   * One asset and its maintenance history.
   *
   * `history` is empty today because `maintenance_requests` arrives in P5. The
   * field is in the contract now so the client can render "no history yet" rather
   * than the field appearing later and breaking every consumer.
   */
  async getAsset(scope: TenantScope, assetId: string): Promise<AssetDetailResponse> {
    const asset = await withTenant(this.db, scope.tenantId, (tx) =>
      requireAsset(tx, scope.tenantId, assetId),
    );
    return { asset: mapAsset(asset), history: [] };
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
            ...(input.status !== undefined ? { status: input.status } : {}),
            updatedAt: new Date(),
          })
          .where(and(eq(assets.tenantId, scope.tenantId), eq(assets.id, assetId)))
          .returning();
        if (!row) throw notFound('الأصل غير موجود.');
        return row;
      });
      return mapAsset(updated);
    } catch (error) {
      throw translateAssetError(error);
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

async function requireProperty(tx: Transaction, tenantId: string, propertyId: string) {
  const [row] = await tx
    .select({ id: properties.id })
    .from(properties)
    .where(and(eq(properties.tenantId, tenantId), eq(properties.id, propertyId)));
  if (!row) throw notFound('العقار غير موجود.');
  return row;
}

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

function notFound(message: string): AppError {
  return new AppError('NOT_FOUND', 404, message);
}

/**
 * Names the field a constraint refused.
 *
 * `serial` is the only unique column on this table, so that is the field a caller
 * has to change; anything else is a bug and is rethrown untouched.
 */
function translateAssetError(error: unknown): unknown {
  if (isUniqueViolation(error)) {
    return new AppError('CONFLICT', 409, 'هذا الرقم التسلسلي مستخدم بالفعل.', [
      { path: 'serial', message: 'already in use' },
    ]);
  }
  return error;
}
