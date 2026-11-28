import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  createBuilding,
  createCategory,
  createMembership,
  createOrganization,
  createProperty,
  createRequest,
  createUnit,
  createUser,
  createWorkLog,
  createWorkOrder,
  createWorkOrderAssignment,
  expectPgError,
} from '../../test/factories.js';
import { startTestDatabase, type TestDatabase } from '../../test/helpers/database.js';

import { workOrderAssignments, workOrders } from './index.js';

/**
 * Schema-level guarantees for work orders (P6-T1).
 *
 * The aggregation rules are a pure function with their own suite; this file is about
 * what the database refuses regardless of the service: a second live assignment for
 * the same person, an assignment pointing at another tenant's member, and a completed
 * job with no completion time.
 */
describe('work order schema', () => {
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

  /** A tenant, a request, and two active members to assign. */
  async function fixture() {
    const org = await createOrganization(tdb.db);
    const property = await createProperty(tdb.db, { tenantId: org.id });
    const building = await createBuilding(tdb.db, { tenantId: org.id, propertyId: property.id });
    const unit = await createUnit(tdb.db, { tenantId: org.id, buildingId: building.id });
    const category = await createCategory(tdb.db, { tenantId: org.id });

    const requester = await createMembership(tdb.db, {
      tenantId: org.id,
      userId: (await createUser(tdb.db)).id,
      status: 'active',
    });
    const technician = await createMembership(tdb.db, {
      tenantId: org.id,
      userId: (await createUser(tdb.db)).id,
      status: 'active',
    });
    const helper = await createMembership(tdb.db, {
      tenantId: org.id,
      userId: (await createUser(tdb.db)).id,
      status: 'active',
    });

    const request = await createRequest(tdb.db, {
      tenantId: org.id,
      propertyId: property.id,
      unitId: unit.id,
      categoryId: category.id,
      requesterMemberId: requester.id,
    });

    return { org, request, technician, helper, property };
  }

  it('allows a lead and a helper, and refuses the same person twice', async () => {
    const f = await fixture();
    const order = await createWorkOrder(tdb.db, {
      tenantId: f.org.id,
      requestId: f.request.id,
    });

    await createWorkOrderAssignment(tdb.db, {
      tenantId: f.org.id,
      workOrderId: order.id,
      memberId: f.technician.id,
      role: 'lead',
    });
    const helperRow = await createWorkOrderAssignment(tdb.db, {
      tenantId: f.org.id,
      workOrderId: order.id,
      memberId: f.helper.id,
      role: 'helper',
    });
    expect(helperRow.role).toBe('helper');

    // The partial unique index is on *live* assignments, so this is the same person
    // holding the same job twice — which is not a team.
    await expectPgError(
      createWorkOrderAssignment(tdb.db, {
        tenantId: f.org.id,
        workOrderId: order.id,
        memberId: f.technician.id,
        role: 'helper',
      }),
      '23505',
    );

    // After unassigning, the same person can be assigned again: history is rows.
    await tdb.db
      .update(workOrderAssignments)
      .set({ unassignedAt: new Date() })
      .where(eq(workOrderAssignments.memberId, f.technician.id));

    const reassigned = await createWorkOrderAssignment(tdb.db, {
      tenantId: f.org.id,
      workOrderId: order.id,
      memberId: f.technician.id,
      role: 'lead',
    });
    expect(reassigned.unassignedAt).toBeNull();
  });

  it('refuses an assignment to a member of another tenant', async () => {
    const mine = await fixture();
    const theirs = await fixture();
    const order = await createWorkOrder(tdb.db, {
      tenantId: mine.org.id,
      requestId: mine.request.id,
    });

    await expectPgError(
      createWorkOrderAssignment(tdb.db, {
        tenantId: mine.org.id,
        workOrderId: order.id,
        memberId: theirs.technician.id,
      }),
      '23503',
    );
  });

  it('refuses a completed order with no completion time', async () => {
    const f = await fixture();

    await expectPgError(
      createWorkOrder(tdb.db, {
        tenantId: f.org.id,
        requestId: f.request.id,
        status: 'completed',
      }),
      '23514',
    );
  });

  it('refuses a work order for a request in another tenant, and a bad status', async () => {
    const mine = await fixture();
    const theirs = await fixture();

    await expectPgError(
      createWorkOrder(tdb.db, { tenantId: mine.org.id, requestId: theirs.request.id }),
      '23503',
    );

    await expectPgError(
      createWorkOrder(tdb.db, {
        tenantId: mine.org.id,
        requestId: mine.request.id,
        status: 'teleported',
      }),
      '23514',
    );
  });

  it('records a work log in minutes, capped at a day', async () => {
    const f = await fixture();
    const order = await createWorkOrder(tdb.db, {
      tenantId: f.org.id,
      requestId: f.request.id,
    });

    const log = await createWorkLog(tdb.db, {
      tenantId: f.org.id,
      workOrderId: order.id,
      authorMemberId: f.technician.id,
      minutes: 45,
    });
    expect(log.minutes).toBe(45);

    // 1 441 minutes is a typo, and one that would corrupt every workload sum.
    await expectPgError(
      createWorkLog(tdb.db, {
        tenantId: f.org.id,
        workOrderId: order.id,
        authorMemberId: f.technician.id,
        minutes: 1441,
      }),
      '23514',
    );

    // The order is untouched by logging time against it.
    const [row] = await tdb.db.select().from(workOrders).where(eq(workOrders.id, order.id));
    expect(row?.status).toBe('assigned');
  });
});
