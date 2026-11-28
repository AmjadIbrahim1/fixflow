import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  createAsset,
  createBuilding,
  createMembership,
  createOrganization,
  createProperty,
  createUnit,
  createUnitMember,
  createUser,
  expectPgError,
} from '../../test/factories.js';
import { startTestDatabase, type TestDatabase } from '../../test/helpers/database.js';

import { properties, units } from './index.js';

/**
 * Schema-level guarantees for the physical hierarchy (P4-T1).
 *
 * Real PostgreSQL, not a fake: every assertion below is decided by a constraint,
 * an index predicate, or a composite foreign key. A unit test against a mock
 * would prove that we built a Drizzle object, not that the database refuses the
 * write.
 *
 * The two ideas worth reading the tests for:
 *
 *  - `properties(tenant_id, code)` is a **partial** unique index
 *    (`WHERE deleted_at IS NULL`), which is what lets a soft-deleted property
 *    keep its code while a new one reuses it (edgeCases E36).
 *  - every parent relationship is a **composite** key on `(tenant_id, id)`, so a
 *    child row in tenant A cannot name a parent in tenant B even if the service
 *    layer has a bug (R6, edgeCases E8).
 */
describe('property hierarchy schema', () => {
  let tdb: TestDatabase;

  beforeAll(async () => {
    tdb = await startTestDatabase();
  }, 180_000);

  afterAll(async () => {
    await tdb.close();
  });

  beforeEach(async () => {
    await tdb.truncateAll();
  });

  describe('properties', () => {
    it('applies the documented defaults', async () => {
      const org = await createOrganization(tdb.db);
      const property = await createProperty(tdb.db, {
        tenantId: org.id,
        name: 'Nile Tower',
        code: 'NT-1',
      });

      expect(property.tenantId).toBe(org.id);
      expect(property.city).toBeNull();
      expect(property.address).toBeNull();
      expect(property.deletedAt).toBeNull();
      expect(property.createdAt).toBeInstanceOf(Date);
    });

    it('rejects a duplicate code in the same tenant', async () => {
      const org = await createOrganization(tdb.db);
      await createProperty(tdb.db, { tenantId: org.id, code: 'NT-1' });

      await expectPgError(createProperty(tdb.db, { tenantId: org.id, code: 'NT-1' }), '23505');
    });

    it('allows the same code again after the first property is soft-deleted', async () => {
      const org = await createOrganization(tdb.db);
      const first = await createProperty(tdb.db, { tenantId: org.id, code: 'NT-1' });

      await tdb.db
        .update(properties)
        .set({ deletedAt: new Date() })
        .where(eq(properties.id, first.id));

      // The live-index predicate is what makes this legal: a retired property
      // keeps its code on its own row, and the code becomes available again.
      const second = await createProperty(tdb.db, { tenantId: org.id, code: 'NT-1' });
      expect(second.id).not.toBe(first.id);
      expect(second.deletedAt).toBeNull();
    });

    it('allows the same code in a different tenant', async () => {
      const orgA = await createOrganization(tdb.db);
      const orgB = await createOrganization(tdb.db);

      await createProperty(tdb.db, { tenantId: orgA.id, code: 'NT-1' });
      const propertyB = await createProperty(tdb.db, { tenantId: orgB.id, code: 'NT-1' });

      expect(propertyB.tenantId).toBe(orgB.id);
    });

    it.each([
      ['a blank name', { name: '   ' }],
      ['an empty code', { code: '' }],
      ['a code with a space', { code: 'NT 1' }],
      ['a code longer than 32 characters', { code: 'x'.repeat(33) }],
    ])('rejects %s', async (_label, overrides) => {
      const org = await createOrganization(tdb.db);
      await expectPgError(createProperty(tdb.db, { tenantId: org.id, ...overrides }), '23514');
    });
  });

  describe('buildings', () => {
    it('belongs to a property in the same tenant', async () => {
      const org = await createOrganization(tdb.db);
      const property = await createProperty(tdb.db, { tenantId: org.id });
      const building = await createBuilding(tdb.db, {
        tenantId: org.id,
        propertyId: property.id,
        name: 'Block A',
      });

      expect(building.propertyId).toBe(property.id);
      expect(building.floors).toBeNull();
    });

    it('rejects a property that belongs to another tenant', async () => {
      const orgA = await createOrganization(tdb.db);
      const orgB = await createOrganization(tdb.db);
      const propertyB = await createProperty(tdb.db, { tenantId: orgB.id });

      // Tenant A's context naming tenant B's property: the composite FK is the
      // only thing standing between a service bug and a cross-tenant row.
      await expectPgError(
        createBuilding(tdb.db, { tenantId: orgA.id, propertyId: propertyB.id, name: 'Block A' }),
        '23503',
      );
    });

    it('rejects two live buildings with the same name in one property', async () => {
      const org = await createOrganization(tdb.db);
      const property = await createProperty(tdb.db, { tenantId: org.id });
      await createBuilding(tdb.db, { tenantId: org.id, propertyId: property.id, name: 'Block A' });

      await expectPgError(
        createBuilding(tdb.db, { tenantId: org.id, propertyId: property.id, name: 'Block A' }),
        '23505',
      );
    });
  });

  describe('units', () => {
    it('starts vacant and rejects an unknown status', async () => {
      const org = await createOrganization(tdb.db);
      const property = await createProperty(tdb.db, { tenantId: org.id });
      const building = await createBuilding(tdb.db, { tenantId: org.id, propertyId: property.id });
      const unit = await createUnit(tdb.db, { tenantId: org.id, buildingId: building.id });

      expect(unit.status).toBe('vacant');

      await expectPgError(
        createUnit(tdb.db, { tenantId: org.id, buildingId: building.id, status: 'haunted' }),
        '23514',
      );
    });

    it('keeps its id when moved to another building', async () => {
      const org = await createOrganization(tdb.db);
      const property = await createProperty(tdb.db, { tenantId: org.id });
      const first = await createBuilding(tdb.db, {
        tenantId: org.id,
        propertyId: property.id,
        name: 'Block A',
      });
      const second = await createBuilding(tdb.db, {
        tenantId: org.id,
        propertyId: property.id,
        name: 'Block B',
      });
      const unit = await createUnit(tdb.db, { tenantId: org.id, buildingId: first.id });

      await tdb.db.update(units).set({ buildingId: second.id }).where(eq(units.id, unit.id));

      const [moved] = await tdb.db.select().from(units).where(eq(units.id, unit.id));
      expect(moved?.id).toBe(unit.id);
      expect(moved?.buildingId).toBe(second.id);
    });

    it('rejects a building that belongs to another tenant', async () => {
      const orgA = await createOrganization(tdb.db);
      const orgB = await createOrganization(tdb.db);
      const propertyB = await createProperty(tdb.db, { tenantId: orgB.id });
      const buildingB = await createBuilding(tdb.db, {
        tenantId: orgB.id,
        propertyId: propertyB.id,
      });

      await expectPgError(
        createUnit(tdb.db, { tenantId: orgA.id, buildingId: buildingB.id }),
        '23503',
      );
    });
  });

  describe('unit members', () => {
    async function fixture(): Promise<{
      tenantId: string;
      buildingId: string;
      unitId: string;
      memberId: string;
      otherMemberId: string;
    }> {
      const org = await createOrganization(tdb.db);
      const property = await createProperty(tdb.db, { tenantId: org.id });
      const building = await createBuilding(tdb.db, { tenantId: org.id, propertyId: property.id });
      const unit = await createUnit(tdb.db, { tenantId: org.id, buildingId: building.id });
      const user = await createUser(tdb.db);
      const otherUser = await createUser(tdb.db);
      const member = await createMembership(tdb.db, {
        tenantId: org.id,
        userId: user.id,
        status: 'active',
      });
      const otherMember = await createMembership(tdb.db, {
        tenantId: org.id,
        userId: otherUser.id,
        status: 'active',
      });

      return {
        tenantId: org.id,
        buildingId: building.id,
        unitId: unit.id,
        memberId: member.id,
        otherMemberId: otherMember.id,
      };
    }

    it('links a member to a unit with a relation', async () => {
      const f = await fixture();
      const link = await createUnitMember(tdb.db, {
        tenantId: f.tenantId,
        unitId: f.unitId,
        memberId: f.memberId,
        relation: 'owner',
        isPrimary: true,
      });

      expect(link.relation).toBe('owner');
      expect(link.isPrimary).toBe(true);
    });

    it('rejects a member that belongs to another tenant', async () => {
      const f = await fixture();
      const otherOrg = await createOrganization(tdb.db);
      const stranger = await createUser(tdb.db);
      const foreignMember = await createMembership(tdb.db, {
        tenantId: otherOrg.id,
        userId: stranger.id,
        status: 'active',
      });

      // `member_id` points at the membership row, not the global user, so this
      // is a foreign key rather than a promise the service makes.
      await expectPgError(
        createUnitMember(tdb.db, {
          tenantId: f.tenantId,
          unitId: f.unitId,
          memberId: foreignMember.id,
        }),
        '23503',
      );
    });

    it('allows a resident to own more than one unit', async () => {
      const f = await fixture();
      const secondUnit = await createUnit(tdb.db, {
        tenantId: f.tenantId,
        buildingId: f.buildingId,
      });

      await createUnitMember(tdb.db, {
        tenantId: f.tenantId,
        unitId: f.unitId,
        memberId: f.memberId,
      });
      const second = await createUnitMember(tdb.db, {
        tenantId: f.tenantId,
        unitId: secondUnit.id,
        memberId: f.memberId,
      });

      expect(second.memberId).toBe(f.memberId);
    });

    it('allows only one primary member per unit', async () => {
      const f = await fixture();
      await createUnitMember(tdb.db, {
        tenantId: f.tenantId,
        unitId: f.unitId,
        memberId: f.memberId,
        isPrimary: true,
      });

      await expectPgError(
        createUnitMember(tdb.db, {
          tenantId: f.tenantId,
          unitId: f.unitId,
          memberId: f.otherMemberId,
          isPrimary: true,
        }),
        '23505',
      );
    });

    it('rejects the same member twice on one unit', async () => {
      const f = await fixture();
      await createUnitMember(tdb.db, {
        tenantId: f.tenantId,
        unitId: f.unitId,
        memberId: f.memberId,
      });

      await expectPgError(
        createUnitMember(tdb.db, {
          tenantId: f.tenantId,
          unitId: f.unitId,
          memberId: f.memberId,
        }),
        '23505',
      );
    });

    it.each([
      ['an empty relation', { relation: '' }],
      ['an unknown relation', { relation: 'squatter' }],
    ])('rejects %s', async (_label, overrides) => {
      const f = await fixture();
      await expectPgError(
        createUnitMember(tdb.db, {
          tenantId: f.tenantId,
          unitId: f.unitId,
          memberId: f.memberId,
          ...overrides,
        }),
        '23514',
      );
    });
  });

  describe('assets', () => {
    it('defaults to active and records where it is installed', async () => {
      const org = await createOrganization(tdb.db);
      const property = await createProperty(tdb.db, { tenantId: org.id });
      const building = await createBuilding(tdb.db, { tenantId: org.id, propertyId: property.id });
      const unit = await createUnit(tdb.db, { tenantId: org.id, buildingId: building.id });
      const asset = await createAsset(tdb.db, {
        tenantId: org.id,
        propertyId: property.id,
        unitId: unit.id,
        name: 'Split unit 12k',
        serial: 'SN-0001',
      });

      expect(asset.status).toBe('active');
      expect(asset.unitId).toBe(unit.id);
    });

    it('allows a property-level asset with no unit', async () => {
      const org = await createOrganization(tdb.db);
      const property = await createProperty(tdb.db, { tenantId: org.id });
      const asset = await createAsset(tdb.db, { tenantId: org.id, propertyId: property.id });

      expect(asset.unitId).toBeNull();
    });

    it('rejects an unknown status', async () => {
      const org = await createOrganization(tdb.db);
      const property = await createProperty(tdb.db, { tenantId: org.id });

      await expectPgError(
        createAsset(tdb.db, { tenantId: org.id, propertyId: property.id, status: 'broken' }),
        '23514',
      );
    });

    it('rejects a duplicate serial in the same tenant but not across tenants', async () => {
      const orgA = await createOrganization(tdb.db);
      const orgB = await createOrganization(tdb.db);
      const propertyA = await createProperty(tdb.db, { tenantId: orgA.id });
      const propertyB = await createProperty(tdb.db, { tenantId: orgB.id });

      await createAsset(tdb.db, { tenantId: orgA.id, propertyId: propertyA.id, serial: 'SN-1' });

      await expectPgError(
        createAsset(tdb.db, { tenantId: orgA.id, propertyId: propertyA.id, serial: 'SN-1' }),
        '23505',
      );
      const other = await createAsset(tdb.db, {
        tenantId: orgB.id,
        propertyId: propertyB.id,
        serial: 'SN-1',
      });
      expect(other.serial).toBe('SN-1');
    });
  });

  it('creates the whole hierarchy with a tenant column on every table', async () => {
    // A cheap catalogue assertion, on purpose: the RLS coverage test in
    // `tenant-rls.integration.test.ts` keys off a `tenant_id` column, so a table
    // that forgot one would silently escape it. This makes the omission fail
    // here first, where the message says which table.
    const { rows } = await tdb.pool.query<{ tablename: string; has_tenant: boolean }>(
      `select c.relname as tablename,
              exists (
                select 1 from information_schema.columns col
                 where col.table_schema = 'public'
                   and col.table_name = c.relname
                   and col.column_name = 'tenant_id'
              ) as has_tenant
         from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public'
          and c.relkind = 'r'
          and c.relname = any($1::text[])
        order by c.relname`,
      [['assets', 'buildings', 'properties', 'unit_members', 'units']],
    );

    expect(rows).toHaveLength(5);
    for (const row of rows) {
      expect(row.has_tenant, `${row.tablename} is missing tenant_id`).toBe(true);
    }
  });
});
