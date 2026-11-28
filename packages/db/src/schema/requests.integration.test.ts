import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  createAsset,
  createBuilding,
  createCategory,
  createMembership,
  createOrganization,
  createProperty,
  createRequest,
  createUnit,
  createUser,
  expectPgError,
} from '../../test/factories.js';
import { startTestDatabase, type TestDatabase } from '../../test/helpers/database.js';
import { nextRequestCode } from '../request-code.js';
import { withTenant } from '../tenant.js';

import { maintenanceRequests, relatedRequests } from './index.js';

/**
 * Schema-level guarantees for the request domain (P5-T2).
 *
 * The status machine is a pure function with its own suite; this file is about
 * what the database refuses regardless of the service: a request whose unit is in
 * another tenant, a cancelled request with no reason, two requests sharing a code,
 * and a request related to itself.
 */
describe('request schema', () => {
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

  /** A tenant with the minimum structure a request needs. */
  async function fixture() {
    const org = await createOrganization(tdb.db);
    const property = await createProperty(tdb.db, { tenantId: org.id });
    const building = await createBuilding(tdb.db, {
      tenantId: org.id,
      propertyId: property.id,
    });
    const unit = await createUnit(tdb.db, { tenantId: org.id, buildingId: building.id });
    const category = await createCategory(tdb.db, { tenantId: org.id });
    const user = await createUser(tdb.db);
    const member = await createMembership(tdb.db, {
      tenantId: org.id,
      userId: user.id,
      status: 'active',
    });

    return { org, property, building, unit, category, member };
  }

  it('stores a request with its code, priority, and requester', async () => {
    const f = await fixture();

    const request = await createRequest(tdb.db, {
      tenantId: f.org.id,
      propertyId: f.property.id,
      unitId: f.unit.id,
      buildingIdSnapshot: f.building.id,
      categoryId: f.category.id,
      requesterMemberId: f.member.id,
      code: 'REQ-000001',
    });

    expect(request.status).toBe('pending');
    expect(request.priority).toBe('medium');
    expect(request.source).toBe('web');
    expect(request.version).toBe(1);
    expect(request.reopenCount).toBe(0);
    expect(request.closedAt).toBeNull();
  });

  it('refuses a duplicate code inside a tenant but allows it in another tenant', async () => {
    const f = await fixture();
    const base = {
      propertyId: f.property.id,
      requesterMemberId: f.member.id,
      code: 'REQ-000001',
    };

    await createRequest(tdb.db, { tenantId: f.org.id, ...base });
    await expectPgError(createRequest(tdb.db, { tenantId: f.org.id, ...base }), '23505');

    const other = await fixture();
    const request = await createRequest(tdb.db, {
      tenantId: other.org.id,
      ...base,
      propertyId: other.property.id,
      requesterMemberId: other.member.id,
    });
    expect(request.code).toBe('REQ-000001');
  });

  it('refuses a cancelled request without a reason', async () => {
    const f = await fixture();

    await expectPgError(
      createRequest(tdb.db, {
        tenantId: f.org.id,
        propertyId: f.property.id,
        requesterMemberId: f.member.id,
        status: 'cancelled',
      }),
      '23514',
    );
  });

  it('refuses an unknown status or priority', async () => {
    const f = await fixture();
    const base = {
      tenantId: f.org.id,
      propertyId: f.property.id,
      requesterMemberId: f.member.id,
    };

    await expectPgError(createRequest(tdb.db, { ...base, status: 'escalated' }), '23514');
    await expectPgError(createRequest(tdb.db, { ...base, priority: 'urgent' }), '23514');
  });

  it('refuses a unit that belongs to another tenant', async () => {
    const mine = await fixture();
    const theirs = await fixture();

    // The composite FK is the wall: a service bug can name another tenant's unit,
    // and the database refuses it.
    await expectPgError(
      createRequest(tdb.db, {
        tenantId: mine.org.id,
        propertyId: mine.property.id,
        unitId: theirs.unit.id,
        requesterMemberId: mine.member.id,
      }),
      '23503',
    );
  });

  it('accepts an asset from another property of the same tenant — that check is the service’s', async () => {
    const f = await fixture();
    const otherProperty = await createProperty(tdb.db, { tenantId: f.org.id });
    const otherAsset = await createAsset(tdb.db, {
      tenantId: f.org.id,
      propertyId: otherProperty.id,
    });

    // Recorded as a boundary, not as a guarantee: the composite FK can only prove
    // that the asset is in this tenant, not that it lives in this property. The
    // service enforces the narrower rule in P5-T3 and tests it there, exactly as
    // the property module does for its own assets.
    const request = await createRequest(tdb.db, {
      tenantId: f.org.id,
      propertyId: f.property.id,
      assetId: otherAsset.id,
      requesterMemberId: f.member.id,
    });
    expect(request.assetId).toBe(otherAsset.id);
  });

  it('refuses a request related to itself', async () => {
    const f = await fixture();
    const request = await createRequest(tdb.db, {
      tenantId: f.org.id,
      propertyId: f.property.id,
      requesterMemberId: f.member.id,
    });

    await expectPgError(
      tdb.db.insert(relatedRequests).values({
        tenantId: f.org.id,
        requestId: request.id,
        relatedRequestId: request.id,
      }),
      '23514',
    );
  });

  it('allocates request codes sequentially per tenant and never reuses them', async () => {
    const f = await fixture();
    const other = await fixture();

    const first = await withTenant(tdb.db, f.org.id, (tx) => nextRequestCode(tx, f.org.id));
    const second = await withTenant(tdb.db, f.org.id, (tx) => nextRequestCode(tx, f.org.id));
    expect(first).toBe('REQ-000001');
    expect(second).toBe('REQ-000002');

    // Each tenant has its own series.
    const otherFirst = await withTenant(tdb.db, other.org.id, (tx) =>
      nextRequestCode(tx, other.org.id),
    );
    expect(otherFirst).toBe('REQ-000001');

    // Deleting the request that held `REQ-000002` must not free the number: a code
    // that has been printed or emailed can never point at a different request.
    await tdb.db.delete(maintenanceRequests).where(eq(maintenanceRequests.code, second));
    const third = await withTenant(tdb.db, f.org.id, (tx) => nextRequestCode(tx, f.org.id));
    expect(third).toBe('REQ-000003');
  });
});
