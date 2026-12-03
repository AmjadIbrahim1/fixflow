import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  createMembership,
  createOrganization,
  createProperty,
  createRequest,
  createUser,
  createVendor,
  createVendorQuote,
  createWorkOrder,
  createWorkOrderVendorAssignment,
  expectPgError,
} from '../../test/factories.js';
import { startTestDatabase, type TestDatabase } from '../../test/helpers/database.js';

import { vendors, workOrderVendorAssignments } from './vendors.js';

/**
 * The vendor tables (P10-T4).
 *
 * What the API cannot prove is what the *database* guarantees: a price is a
 * decimal with two places, a quote cannot claim a state its timestamps
 * contradict, one vendor holds one live job, and a quote can never name another
 * tenant's work order. Each of those is a rule the next module (billing, P11)
 * will rely on without re-checking it.
 */
describe('vendor schema', () => {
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

  /** A tenant with one property, one resident, one work order, and one vendor. */
  async function seed(label = 'a') {
    const org = await createOrganization(tdb.db, { slug: `vendors-${label}` });
    const user = await createUser(tdb.db, { email: `vendor-test-${label}@example.test` });
    const member = await createMembership(tdb.db, { tenantId: org.id, userId: user.id });
    const property = await createProperty(tdb.db, { tenantId: org.id });
    const request = await createRequest(tdb.db, {
      tenantId: org.id,
      propertyId: property.id,
      requesterMemberId: member.id,
    });
    const order = await createWorkOrder(tdb.db, { tenantId: org.id, requestId: request.id });
    const vendor = await createVendor(tdb.db, { tenantId: org.id });
    return { org, user, member, property, request, order, vendor };
  }

  it('keeps one live vendor per work order and allows re-assigning after unassignment', async () => {
    const { org, order, vendor } = await seed();

    const first = await createWorkOrderVendorAssignment(tdb.db, {
      tenantId: org.id,
      workOrderId: order.id,
      vendorId: vendor.id,
    });

    await expectPgError(
      createWorkOrderVendorAssignment(tdb.db, {
        tenantId: org.id,
        workOrderId: order.id,
        vendorId: vendor.id,
      }),
      '23505', // unique_violation: the partial index counts live rows only
    );

    await tdb.db
      .update(workOrderVendorAssignments)
      .set({ unassignedAt: new Date() })
      .where(eq(workOrderVendorAssignments.id, first.id));

    const second = await createWorkOrderVendorAssignment(tdb.db, {
      tenantId: org.id,
      workOrderId: order.id,
      vendorId: vendor.id,
    });

    expect(second.id).not.toBe(first.id);
  });

  it("refuses a quote against another tenant's work order", async () => {
    const a = await seed('a');
    const b = await seed('b');

    await expectPgError(
      createVendorQuote(tdb.db, {
        tenantId: a.org.id,
        workOrderId: b.order.id,
        vendorId: a.vendor.id,
        amount: '100.00',
      }),
      '23503', // foreign_key_violation: the composite FK spans (tenant_id, id)
    );
  });

  it('requires a submitted time on a submitted quote and a decider on a decided one', async () => {
    const { org, order, vendor } = await seed();

    await expectPgError(
      createVendorQuote(tdb.db, {
        tenantId: org.id,
        workOrderId: order.id,
        vendorId: vendor.id,
        amount: '250.00',
        status: 'submitted',
      }),
      '23514', // check_violation: submitted without submitted_at
    );

    await expectPgError(
      createVendorQuote(tdb.db, {
        tenantId: org.id,
        workOrderId: order.id,
        vendorId: vendor.id,
        amount: '250.00',
        status: 'approved',
        submittedAt: new Date(),
      }),
      '23514', // approved without a decider
    );
  });

  it('rounds the amount to two places and pins the currency to EGP', async () => {
    const { org, order, vendor } = await seed();

    const quote = await createVendorQuote(tdb.db, {
      tenantId: org.id,
      workOrderId: order.id,
      vendorId: vendor.id,
      amount: '123.456',
    });

    // numeric(12,2) settles at 123.46; a third decimal cannot survive the round trip.
    expect(quote.amount).toBe('123.46');

    await expectPgError(
      createVendorQuote(tdb.db, {
        tenantId: org.id,
        workOrderId: order.id,
        vendorId: vendor.id,
        amount: '10.00',
        currency: 'USD',
      }),
      '23514',
    );
  });

  it("lets a retired vendor's name be reused while its history keeps pointing at it", async () => {
    const { org, order } = await seed();

    const first = await createVendor(tdb.db, { tenantId: org.id, name: 'ACME' });
    await expectPgError(createVendor(tdb.db, { tenantId: org.id, name: 'ACME' }), '23505');

    await tdb.db.update(vendors).set({ deletedAt: new Date() }).where(eq(vendors.id, first.id));

    // A quote received before retirement still references the row: retiring is
    // not deleting, which is the whole point of R3 applying to vendors.
    const quote = await createVendorQuote(tdb.db, {
      tenantId: org.id,
      workOrderId: order.id,
      vendorId: first.id,
      amount: '5.00',
    });
    expect(quote.vendorId).toBe(first.id);

    const second = await createVendor(tdb.db, { tenantId: org.id, name: 'ACME' });
    expect(second.id).not.toBe(first.id);
  });
});
