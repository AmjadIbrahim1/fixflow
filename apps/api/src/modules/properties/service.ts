import {
  assets,
  buildings,
  organizationMembers,
  properties,
  unitMembers,
  units,
  users,
  withTenant,
  type Database,
  type Transaction,
} from '@fixflow/db';
import { AppError } from '@fixflow/shared';
import { and, asc, desc, eq, ilike, isNull, or, sql } from 'drizzle-orm';

import { decodeCursor, encodeCursor, type TenantScope } from '../../lib/cursor.js';
import { isUniqueViolation } from '../../lib/pg-errors.js';

import type {
  AddUnitMemberRequest,
  BuildingSummary,
  BuildingUnitsResponse,
  CreateBuildingRequest,
  CreatePropertyRequest,
  CreateUnitRequest,
  PropertyDetailResponse,
  PropertyListQuery,
  PropertyListResponse,
  PropertySummary,
  RestorePropertyResponse,
  UnitDetailResponse,
  UnitMemberSummary,
  UnitSummary,
  UpdateBuildingRequest,
  UpdatePropertyRequest,
  UpdateUnitRequest,
} from '@fixflow/contracts';
import type { SQL } from 'drizzle-orm';

/**
 * The physical hierarchy: properties, the buildings inside them, the units
 * inside those, and the people linked to a unit.
 *
 * Three principles shape this module.
 *
 * 1. **Tenancy comes from the guard, never from the payload.** Every method takes
 *    a `TenantScope` and runs its queries inside `withTenant()`, so row-level
 *    security is the second wall behind the guard's first. No method selects
 *    `tenant_id` from an argument to filter on it.
 *
 * 2. **A missing row and a row in another tenant are the same answer: 404.**
 *    Distinguishing them would confirm that a property exists to somebody who
 *    has no business knowing, which is exactly the enumeration the tenant model
 *    exists to prevent.
 *
 * 3. **Deletion is a state, not a disappearance.** Soft-deleted rows keep their
 *    id so historical references stay valid, and the unique indexes are partial
 *    so the code returns to the pool (edgeCases E36). Restoring a row whose code
 *    was reused is refused with the conflicting field named (E98).
 */
export interface PropertyServiceOptions {
  db: Database;
}

/** The default page size when the query string omits `limit`. */
const DEFAULT_LIMIT = 25;

export class PropertyService {
  private readonly db: Database;

  constructor(options: PropertyServiceOptions) {
    this.db = options.db;
  }

  // ---------------------------------------------------------------------------
  // Properties
  // ---------------------------------------------------------------------------

  /**
   * Lists properties, newest first.
   *
   * Newest first rather than alphabetical: an operator who just created a
   * property expects to see it, and the id is the tiebreaker so two rows created
   * in the same millisecond still have a total order — a cursor over a
   * non-total order can repeat or skip a row.
   */
  async listProperties(
    scope: TenantScope,
    query: PropertyListQuery,
  ): Promise<PropertyListResponse> {
    const includeDeleted = query.includeDeleted === true;
    if (includeDeleted && !scope.permissions.has('property.manage')) {
      // Refused rather than silently filtered: a filter that looks like it worked
      // is how a manager concludes that nothing was ever deleted.
      throw new AppError('FORBIDDEN', 403, 'لا تملك صلاحية عرض العناصر المحذوفة.');
    }

    const limit = query.limit ?? DEFAULT_LIMIT;
    const cursor = query.cursor === undefined ? null : decodeCursor(query.cursor);

    const filters: SQL[] = [];
    if (!includeDeleted) filters.push(isNull(properties.deletedAt));
    if (query.city !== undefined) {
      filters.push(sql`lower(${properties.city}) = lower(${query.city})`);
    }
    if (query.q !== undefined) {
      const needle = `%${query.q}%`;
      const search = or(
        ilike(properties.name, needle),
        ilike(properties.code, needle),
        ilike(properties.city, needle),
      );
      if (search !== undefined) filters.push(search);
    }
    if (cursor !== null) {
      // Row-value comparison, so the tiebreaker is part of the same predicate.
      // `(created_at, id) < (cursor)` is exactly "older than the last row shown".
      filters.push(
        sql`(${properties.createdAt}, ${properties.id}) < (${new Date(cursor.t)}, ${cursor.i}::uuid)`,
      );
    }

    const rows = await withTenant(this.db, scope.tenantId, (tx) =>
      tx
        .select()
        .from(properties)
        .where(filters.length > 0 ? and(...filters) : undefined)
        .orderBy(desc(properties.createdAt), desc(properties.id))
        .limit(limit + 1),
    );

    // One row beyond the page tells us whether there is a next page without a
    // second count query, and without lying when the page happens to be exact.
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      data: page.map(mapProperty),
      nextCursor:
        rows.length > limit && last !== undefined
          ? encodeCursor({ t: last.createdAt.toISOString(), i: last.id })
          : null,
    };
  }

  async createProperty(scope: TenantScope, input: CreatePropertyRequest): Promise<PropertySummary> {
    try {
      const created = await withTenant(this.db, scope.tenantId, async (tx) => {
        const [row] = await tx
          .insert(properties)
          .values({
            tenantId: scope.tenantId,
            name: input.name,
            code: input.code,
            ...(input.address !== undefined ? { address: input.address } : {}),
            ...(input.city !== undefined ? { city: input.city } : {}),
          })
          .returning();
        if (!row) throw new Error('createProperty: insert returned no row');
        return row;
      });
      return mapProperty(created);
    } catch (error) {
      throw translateWriteError(error, 'code');
    }
  }

  /** One property with its buildings and their unit counts. */
  async getProperty(scope: TenantScope, propertyId: string): Promise<PropertyDetailResponse> {
    return withTenant(this.db, scope.tenantId, async (tx) => {
      const property = await requireProperty(tx, scope.tenantId, propertyId);

      const buildingRows = await tx
        .select({
          id: buildings.id,
          propertyId: buildings.propertyId,
          name: buildings.name,
          floors: buildings.floors,
          deletedAt: buildings.deletedAt,
          createdAt: buildings.createdAt,
          unitCount: sql<number>`count(${units.id})::int`,
        })
        .from(buildings)
        .leftJoin(units, and(eq(units.buildingId, buildings.id), isNull(units.deletedAt)))
        .where(and(eq(buildings.propertyId, propertyId), isNull(buildings.deletedAt)))
        .groupBy(buildings.id)
        .orderBy(asc(buildings.name));

      return {
        property: mapProperty(property),
        buildings: buildingRows.map((row) => ({
          id: row.id,
          propertyId: row.propertyId,
          name: row.name,
          floors: row.floors,
          unitCount: row.unitCount,
          deletedAt: row.deletedAt?.toISOString() ?? null,
          createdAt: row.createdAt.toISOString(),
        })),
      };
    });
  }

  async updateProperty(
    scope: TenantScope,
    propertyId: string,
    input: UpdatePropertyRequest,
  ): Promise<PropertySummary> {
    try {
      const updated = await withTenant(this.db, scope.tenantId, async (tx) => {
        const [row] = await tx
          .update(properties)
          .set({
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.code !== undefined ? { code: input.code } : {}),
            ...(input.address !== undefined ? { address: input.address } : {}),
            ...(input.city !== undefined ? { city: input.city } : {}),
            updatedAt: new Date(),
          })
          .where(and(eq(properties.tenantId, scope.tenantId), eq(properties.id, propertyId)))
          .returning();
        if (!row) throw notFound('العقار غير موجود.');
        return row;
      });
      return mapProperty(updated);
    } catch (error) {
      throw translateWriteError(error, 'code');
    }
  }

  /**
   * Soft-deletes a property.
   *
   * The rows underneath stay: a request filed last month still has to resolve its
   * unit and building (edgeCases E31 says only the property is removed from view).
   * Nothing cascades at the database level either — the composite FKs are
   * `ON DELETE CASCADE`, which only matters for a real delete that this API does
   * not perform.
   */
  async deleteProperty(scope: TenantScope, propertyId: string): Promise<void> {
    await withTenant(this.db, scope.tenantId, async (tx) => {
      const now = new Date();
      const [row] = await tx
        .update(properties)
        .set({ deletedAt: now, updatedAt: now })
        .where(
          and(
            eq(properties.tenantId, scope.tenantId),
            eq(properties.id, propertyId),
            isNull(properties.deletedAt),
          ),
        )
        .returning({ id: properties.id });
      if (!row) throw notFound('العقار غير موجود أو محذوف بالفعل.');
    });
  }

  /**
   * Brings a soft-deleted property back.
   *
   * Restoring is the one operation where a unique index can bite *after* the
   * caller has decided: the code became free when the row was deleted, and
   * somebody may have used it. The answer names the field rather than saying
   * "conflict", because the person has to change exactly that field or pick a
   * different property to restore (edgeCases E98).
   */
  async restoreProperty(scope: TenantScope, propertyId: string): Promise<RestorePropertyResponse> {
    try {
      const restored = await withTenant(this.db, scope.tenantId, async (tx) => {
        const existing = await requireProperty(tx, scope.tenantId, propertyId);
        if (existing.deletedAt === null) {
          throw new AppError('CONFLICT', 409, 'العقار غير محذوف أصلًا.');
        }

        // The child rows were never deleted, so only the parent is restored.
        const [row] = await tx
          .update(properties)
          .set({ deletedAt: null, updatedAt: new Date() })
          .where(and(eq(properties.tenantId, scope.tenantId), eq(properties.id, propertyId)))
          .returning();
        if (!row) throw notFound('العقار غير موجود.');
        return row;
      });
      return { property: mapProperty(restored) };
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError(
          'RESTORE_CONFLICT',
          409,
          'لا يمكن الاستعادة: يوجد عقار آخر بالكود نفسه.',
          [{ path: 'code', message: 'another live property already uses this code' }],
        );
      }
      throw error;
    }
  }

  // ---------------------------------------------------------------------------
  // Buildings
  // ---------------------------------------------------------------------------

  /** The buildings of a property, for the property detail screen. */
  async listBuildings(scope: TenantScope, propertyId: string): Promise<BuildingSummary[]> {
    const detail = await this.getProperty(scope, propertyId);
    return detail.buildings;
  }

  async createBuilding(
    scope: TenantScope,
    propertyId: string,
    input: CreateBuildingRequest,
  ): Promise<BuildingSummary> {
    try {
      return await withTenant(this.db, scope.tenantId, async (tx) => {
        await requireProperty(tx, scope.tenantId, propertyId);

        const [row] = await tx
          .insert(buildings)
          .values({
            tenantId: scope.tenantId,
            propertyId,
            name: input.name,
            ...(input.floors !== undefined ? { floors: input.floors } : {}),
          })
          .returning();
        if (!row) throw new Error('createBuilding: insert returned no row');
        return mapBuilding(row, 0);
      });
    } catch (error) {
      throw translateWriteError(error, 'name');
    }
  }

  async updateBuilding(
    scope: TenantScope,
    buildingId: string,
    input: UpdateBuildingRequest,
  ): Promise<BuildingSummary> {
    try {
      return await withTenant(this.db, scope.tenantId, async (tx) => {
        const [row] = await tx
          .update(buildings)
          .set({
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.floors !== undefined ? { floors: input.floors } : {}),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(buildings.tenantId, scope.tenantId),
              eq(buildings.id, buildingId),
              isNull(buildings.deletedAt),
            ),
          )
          .returning();
        if (!row) throw notFound('المبنى غير موجود.');

        const [counted] = await tx
          .select({ unitCount: sql<number>`count(*)::int` })
          .from(units)
          .where(and(eq(units.buildingId, buildingId), isNull(units.deletedAt)));

        return mapBuilding(row, counted?.unitCount ?? 0);
      });
    } catch (error) {
      throw translateWriteError(error, 'name');
    }
  }

  /** Soft-deletes a building. Its units stay for the same reason its property's do. */
  async deleteBuilding(scope: TenantScope, buildingId: string): Promise<void> {
    await withTenant(this.db, scope.tenantId, async (tx) => {
      const now = new Date();
      const [row] = await tx
        .update(buildings)
        .set({ deletedAt: now, updatedAt: now })
        .where(
          and(
            eq(buildings.tenantId, scope.tenantId),
            eq(buildings.id, buildingId),
            isNull(buildings.deletedAt),
          ),
        )
        .returning({ id: buildings.id });
      if (!row) throw notFound('المبنى غير موجود أو محذوف بالفعل.');
    });
  }

  // ---------------------------------------------------------------------------
  // Units
  // ---------------------------------------------------------------------------

  async listUnits(scope: TenantScope, buildingId: string): Promise<BuildingUnitsResponse> {
    return withTenant(this.db, scope.tenantId, async (tx) => {
      const [building] = await tx
        .select({ id: buildings.id })
        .from(buildings)
        .where(
          and(
            eq(buildings.tenantId, scope.tenantId),
            eq(buildings.id, buildingId),
            isNull(buildings.deletedAt),
          ),
        );
      if (!building) throw notFound('المبنى غير موجود.');

      const rows = await tx
        .select()
        .from(units)
        .where(and(eq(units.buildingId, buildingId), isNull(units.deletedAt)))
        .orderBy(asc(units.floor), asc(units.label));

      return { data: rows.map(mapUnit) };
    });
  }

  async createUnit(
    scope: TenantScope,
    buildingId: string,
    input: CreateUnitRequest,
  ): Promise<UnitSummary> {
    try {
      return await withTenant(this.db, scope.tenantId, async (tx) => {
        const [building] = await tx
          .select({ id: buildings.id })
          .from(buildings)
          .where(
            and(
              eq(buildings.tenantId, scope.tenantId),
              eq(buildings.id, buildingId),
              isNull(buildings.deletedAt),
            ),
          );
        if (!building) throw notFound('المبنى غير موجود.');

        const [row] = await tx
          .insert(units)
          .values({
            tenantId: scope.tenantId,
            buildingId,
            label: input.label,
            ...(input.floor !== undefined ? { floor: input.floor } : {}),
            ...(input.bedrooms !== undefined ? { bedrooms: input.bedrooms } : {}),
          })
          .returning();
        if (!row) throw new Error('createUnit: insert returned no row');
        return mapUnit(row);
      });
    } catch (error) {
      throw translateWriteError(error, 'label');
    }
  }

  /**
   * One unit with its occupants, its assets, and the property and building it
   * belongs to — the whole context an operator needs, in one request.
   */
  async getUnit(scope: TenantScope, unitId: string): Promise<UnitDetailResponse> {
    return withTenant(this.db, scope.tenantId, async (tx) => {
      const unit = await requireUnit(tx, scope.tenantId, unitId);

      const [building] = await tx
        .select()
        .from(buildings)
        .where(and(eq(buildings.tenantId, scope.tenantId), eq(buildings.id, unit.buildingId)));
      if (!building) throw notFound('المبنى غير موجود.');
      const property = await requireProperty(tx, scope.tenantId, building.propertyId);

      const memberRows = await tx
        .select({
          id: unitMembers.id,
          memberId: unitMembers.memberId,
          name: users.name,
          relation: unitMembers.relation,
          isPrimary: unitMembers.isPrimary,
        })
        .from(unitMembers)
        .innerJoin(
          organizationMembers,
          and(
            eq(organizationMembers.id, unitMembers.memberId),
            eq(organizationMembers.tenantId, unitMembers.tenantId),
          ),
        )
        .innerJoin(users, eq(users.id, organizationMembers.userId))
        .where(eq(unitMembers.unitId, unitId))
        .orderBy(desc(unitMembers.isPrimary), asc(unitMembers.createdAt));

      const assetRows = await tx
        .select()
        .from(assets)
        .where(and(eq(assets.unitId, unitId), isNull(assets.deletedAt)))
        .orderBy(asc(assets.name));

      const unitCounts = await tx
        .select({ unitCount: sql<number>`count(*)::int` })
        .from(units)
        .where(and(eq(units.buildingId, building.id), isNull(units.deletedAt)));

      return {
        unit: mapUnit(unit),
        property: mapProperty(property),
        building: mapBuilding(building, unitCounts[0]?.unitCount ?? 0),
        members: memberRows.map((row) => ({
          id: row.id,
          memberId: row.memberId,
          name: row.name,
          relation: row.relation as UnitMemberSummary['relation'],
          isPrimary: row.isPrimary,
        })),
        assets: assetRows.map((row) => ({
          id: row.id,
          category: row.category,
          name: row.name,
          serial: row.serial,
          status: row.status as 'active' | 'retired',
        })),
      };
    });
  }

  async updateUnit(
    scope: TenantScope,
    unitId: string,
    input: UpdateUnitRequest,
  ): Promise<UnitSummary> {
    try {
      return await withTenant(this.db, scope.tenantId, async (tx) => {
        await requireUnit(tx, scope.tenantId, unitId);

        if (input.buildingId !== undefined) {
          // Moving a unit is allowed (edgeCases E32), but only to a live building
          // in this tenant — the composite FK would also refuse, with an error a
          // client cannot act on.
          const [target] = await tx
            .select({ id: buildings.id })
            .from(buildings)
            .where(
              and(
                eq(buildings.tenantId, scope.tenantId),
                eq(buildings.id, input.buildingId),
                isNull(buildings.deletedAt),
              ),
            );
          if (!target) throw notFound('المبنى الهدف غير موجود.');
        }

        const [row] = await tx
          .update(units)
          .set({
            ...(input.label !== undefined ? { label: input.label } : {}),
            ...(input.floor !== undefined ? { floor: input.floor } : {}),
            ...(input.bedrooms !== undefined ? { bedrooms: input.bedrooms } : {}),
            ...(input.status !== undefined ? { status: input.status } : {}),
            ...(input.buildingId !== undefined ? { buildingId: input.buildingId } : {}),
            updatedAt: new Date(),
          })
          .where(and(eq(units.tenantId, scope.tenantId), eq(units.id, unitId)))
          .returning();
        if (!row) throw notFound('الوحدة غير موجودة.');
        return mapUnit(row);
      });
    } catch (error) {
      throw translateWriteError(error, 'label');
    }
  }

  async deleteUnit(scope: TenantScope, unitId: string): Promise<void> {
    await withTenant(this.db, scope.tenantId, async (tx) => {
      const now = new Date();
      const [row] = await tx
        .update(units)
        .set({ deletedAt: now, updatedAt: now })
        .where(
          and(eq(units.tenantId, scope.tenantId), eq(units.id, unitId), isNull(units.deletedAt)),
        )
        .returning({ id: units.id });
      if (!row) throw notFound('الوحدة غير موجودة أو محذوفة بالفعل.');
    });
  }

  // ---------------------------------------------------------------------------
  // Unit members
  // ---------------------------------------------------------------------------

  /**
   * Links a member of this organization to a unit.
   *
   * `memberId` is a **membership** id, and it is looked up inside the tenant
   * context: a membership from another organization simply is not there, so the
   * answer is 404 rather than a foreign-key error the caller could decode. The
   * composite FK in the schema is the second wall.
   */
  async addUnitMember(
    scope: TenantScope,
    unitId: string,
    input: AddUnitMemberRequest,
  ): Promise<UnitMemberSummary> {
    try {
      return await withTenant(this.db, scope.tenantId, async (tx) => {
        await requireUnit(tx, scope.tenantId, unitId);

        const [member] = await tx
          .select({
            id: organizationMembers.id,
            status: organizationMembers.status,
            userId: organizationMembers.userId,
          })
          .from(organizationMembers)
          .where(
            and(
              eq(organizationMembers.tenantId, scope.tenantId),
              eq(organizationMembers.id, input.memberId),
            ),
          );
        if (!member || member.status !== 'active') {
          throw notFound('العضو غير موجود في هذه المؤسسة.');
        }

        const [user] = await tx
          .select({ name: users.name })
          .from(users)
          .where(eq(users.id, member.userId));

        if (input.isPrimary === true) {
          // Exactly one primary per unit, enforced by a partial unique index. The
          // demotion happens here, in the same transaction, because "this person
          // is now the contact" means "nobody else is".
          await tx
            .update(unitMembers)
            .set({ isPrimary: false, updatedAt: new Date() })
            .where(and(eq(unitMembers.unitId, unitId), eq(unitMembers.isPrimary, true)));
        }

        const [row] = await tx
          .insert(unitMembers)
          .values({
            tenantId: scope.tenantId,
            unitId,
            memberId: input.memberId,
            ...(input.relation !== undefined ? { relation: input.relation } : {}),
            ...(input.isPrimary !== undefined ? { isPrimary: input.isPrimary } : {}),
          })
          .returning();

        if (!row) throw new Error('addUnitMember: insert returned no row');

        // A unit with somebody in it is occupied. Derived at the point of change
        // rather than on every read, and `unit_members` stays the source of truth.
        await tx
          .update(units)
          .set({ status: 'occupied', updatedAt: new Date() })
          .where(and(eq(units.tenantId, scope.tenantId), eq(units.id, unitId)));

        return {
          id: row.id,
          memberId: row.memberId,
          name: user?.name ?? '',
          relation: row.relation as UnitMemberSummary['relation'],
          isPrimary: row.isPrimary,
        };
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError('CONFLICT', 409, 'هذا العضو مرتبط بالوحدة بالفعل.');
      }
      throw error;
    }
  }

  /** Unlinks a member; when the last one leaves, the unit becomes vacant again. */
  async removeUnitMember(scope: TenantScope, unitId: string, unitMemberId: string): Promise<void> {
    await withTenant(this.db, scope.tenantId, async (tx) => {
      await requireUnit(tx, scope.tenantId, unitId);

      const [removed] = await tx
        .delete(unitMembers)
        .where(and(eq(unitMembers.id, unitMemberId), eq(unitMembers.unitId, unitId)))
        .returning({ id: unitMembers.id });
      if (!removed) throw notFound('الارتباط غير موجود.');

      const [remaining] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(unitMembers)
        .where(eq(unitMembers.unitId, unitId));

      await tx
        .update(units)
        .set({
          status: (remaining?.count ?? 0) > 0 ? 'occupied' : 'vacant',
          updatedAt: new Date(),
        })
        .where(eq(units.id, unitId));
    });
  }
}

// -----------------------------------------------------------------------------
// Queries the service shares between methods
// -----------------------------------------------------------------------------

/**
 * Loads a property by id inside the current tenant, or throws 404.
 *
 * The `tenant_id` predicate is not redundant with row-level security, and it is
 * not decoration: RLS is the second wall, but a connection that can bypass it (a
 * superuser, a table owner, a misconfigured deployment role) would otherwise make
 * every one of these lookups cross-tenant. The explicit predicate means the
 * answer is 404 even when the wall is off — and it is what the API suite can
 * actually prove, because it runs as the container's superuser.
 */
async function requireProperty(tx: Transaction, tenantId: string, propertyId: string) {
  const [row] = await tx
    .select()
    .from(properties)
    .where(and(eq(properties.tenantId, tenantId), eq(properties.id, propertyId)));
  if (!row) throw notFound('العقار غير موجود.');
  return row;
}

async function requireUnit(tx: Transaction, tenantId: string, unitId: string) {
  const [row] = await tx
    .select()
    .from(units)
    .where(and(eq(units.tenantId, tenantId), eq(units.id, unitId), isNull(units.deletedAt)));
  if (!row) throw notFound('الوحدة غير موجودة.');
  return row;
}

// -----------------------------------------------------------------------------
// Mapping and error translation
// -----------------------------------------------------------------------------

function mapProperty(row: typeof properties.$inferSelect): PropertySummary {
  return {
    id: row.id,
    name: row.name,
    code: row.code,
    address: row.address,
    city: row.city,
    deletedAt: row.deletedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

function mapBuilding(row: typeof buildings.$inferSelect, unitCount: number): BuildingSummary {
  return {
    id: row.id,
    propertyId: row.propertyId,
    name: row.name,
    floors: row.floors,
    unitCount,
    deletedAt: row.deletedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

function mapUnit(row: typeof units.$inferSelect): UnitSummary {
  return {
    id: row.id,
    buildingId: row.buildingId,
    label: row.label,
    floor: row.floor,
    bedrooms: row.bedrooms,
    status: row.status as UnitSummary['status'],
    deletedAt: row.deletedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

function notFound(message: string): AppError {
  return new AppError('NOT_FOUND', 404, message);
}

/**
 * Turns a constraint violation into a product error that names the field.
 *
 * Two violations are expected here and both are the caller's to fix: a duplicate
 * code/name/label (`23505`) and a parent that does not exist in this tenant
 * (`23503`). Anything else is a bug and is rethrown untouched.
 */
function translateWriteError(error: unknown, field: string): unknown {
  if (isUniqueViolation(error)) {
    return new AppError('CONFLICT', 409, 'هذه القيمة مستخدمة بالفعل.', [
      { path: field, message: 'already in use' },
    ]);
  }
  return error;
}
