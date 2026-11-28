import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  createBuilding,
  createCategory,
  createMembership,
  createOrganization,
  createProperty,
  createRequest,
  createSlaInstance,
  createSlaPolicy,
  createUnit,
  createUser,
  expectPgError,
} from '../../test/factories.js';
import { startTestDatabase, type TestDatabase } from '../../test/helpers/database.js';

import { slaInstances, slaPolicies } from './sla.js';

/**
 * Schema-level guarantees for the SLA engine (P7-T1).
 *
 * The deadline arithmetic is a pure function with its own suite; this file is
 * about the facts the database refuses to store — a second active policy for one
 * scope, a chain that jumps backwards, an instance pointing at another tenant's
 * request, and a policy whose resolution target precedes its response target.
 */
describe('SLA schema', () => {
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

  /** A tenant, a category, and a request to hang a clock on. */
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
    const request = await createRequest(tdb.db, {
      tenantId: org.id,
      propertyId: property.id,
      unitId: unit.id,
      categoryId: category.id,
      requesterMemberId: requester.id,
    });

    return { org, category, request };
  }

  it('stores a policy with its targets, pause statuses, and multipliers', async () => {
    const { org, category } = await fixture();

    const policy = await createSlaPolicy(tdb.db, {
      tenantId: org.id,
      name: 'Standard',
      categoryId: category.id,
      responseMinutes: 60,
      resolutionMinutes: 480,
      pauseStatuses: ['waiting_parts'],
      criticalMultiplier: '0.50',
      highMultiplier: '0.75',
    });

    expect(policy.version).toBe(1);
    expect(policy.isActive).toBe(true);
    expect(policy.createdFromId).toBeNull();
    expect(policy.pauseStatuses).toEqual(['waiting_parts']);
    // `numeric` comes back as a string: the driver does not coerce it, and a
    // float would lose the exactness the column type was chosen for.
    expect(policy.criticalMultiplier).toBe('0.50');
  });

  it('allows an organization default alongside one active policy per category', async () => {
    const { org, category } = await fixture();

    await createSlaPolicy(tdb.db, { tenantId: org.id, name: 'Default', categoryId: null });
    await createSlaPolicy(tdb.db, {
      tenantId: org.id,
      name: 'Electrical',
      categoryId: category.id,
    });

    // The default's scope is null, which every-null-distinct would have let
    // multiply. This is the shape the two partial indexes protect.
    await expectPgError(
      createSlaPolicy(tdb.db, { tenantId: org.id, name: 'Second default', categoryId: null }),
      '23505',
    );
    await expectPgError(
      createSlaPolicy(tdb.db, {
        tenantId: org.id,
        name: 'Second electrical',
        categoryId: category.id,
      }),
      '23505',
    );
  });

  it('lets a superseded version stay in place while the next one is active', async () => {
    const { org, category } = await fixture();

    const v1 = await createSlaPolicy(tdb.db, {
      tenantId: org.id,
      name: 'Standard',
      categoryId: category.id,
      responseMinutes: 120,
    });

    // Editing a policy is a new row, and this is why the old one has to be
    // deactivated first: the partial unique index allows only one active row per
    // scope, which is what stops "which policy applies?" from depending on order.
    await tdb.db.update(slaPolicies).set({ isActive: false }).where(eq(slaPolicies.id, v1.id));

    const v2 = await createSlaPolicy(tdb.db, {
      tenantId: org.id,
      name: 'Standard',
      categoryId: category.id,
      version: 2,
      createdFromId: v1.id,
      responseMinutes: 30,
    });

    expect(v2.version).toBe(2);
    expect(v2.createdFromId).toBe(v1.id);

    // Both rows are still readable: a past breach keeps the numbers it breached.
    const rows = await tdb.db
      .select()
      .from(slaPolicies)
      .where(eq(slaPolicies.tenantId, org.id))
      .orderBy(slaPolicies.version);
    expect(rows.map((row) => row.version)).toEqual([1, 2]);
    expect(rows.map((row) => row.isActive)).toEqual([false, true]);
  });

  it('refuses a duplicate version in one chain, and a version chain across tenants', async () => {
    const mine = await fixture();
    const theirs = await fixture();

    const v1 = await createSlaPolicy(tdb.db, { tenantId: mine.org.id, name: 'Standard' });

    await expectPgError(
      createSlaPolicy(tdb.db, { tenantId: mine.org.id, name: 'Standard', version: 1 }),
      '23505',
    );

    // Deactivated so the *active* index is not what answers next: the point here
    // is the composite FK, and a second active default would mask it.
    await tdb.db.update(slaPolicies).set({ isActive: false }).where(eq(slaPolicies.id, v1.id));

    const foreign = await createSlaPolicy(tdb.db, { tenantId: theirs.org.id, name: 'Standard' });

    // The composite FK means "this version replaced that one" cannot name a row
    // belonging to another organization.
    await expectPgError(
      createSlaPolicy(tdb.db, {
        tenantId: mine.org.id,
        name: 'Standard',
        version: 2,
        createdFromId: foreign.id,
      }),
      '23503',
    );
  });

  it('refuses a policy whose resolution target precedes its response target', async () => {
    const { org } = await fixture();

    await expectPgError(
      createSlaPolicy(tdb.db, {
        tenantId: org.id,
        responseMinutes: 240,
        resolutionMinutes: 60,
      }),
      '23514',
    );
  });

  it('refuses an unknown pause status, so a typo cannot disable pausing', async () => {
    const { org } = await fixture();

    await expectPgError(
      createSlaPolicy(tdb.db, { tenantId: org.id, pauseStatuses: ['waiting_for_parts'] }),
      '23514',
    );
  });

  it('pins the policy version on the instance and keeps one clock per request', async () => {
    const { org, request } = await fixture();
    const policy = await createSlaPolicy(tdb.db, { tenantId: org.id, version: 3 });

    const instance = await createSlaInstance(tdb.db, {
      tenantId: org.id,
      requestId: request.id,
      policyId: policy.id,
      policyVersion: 3,
    });

    expect(instance.policyVersion).toBe(3);
    expect(instance.priorityMultiplier).toBe('1.00');
    expect(instance.escalationLevel).toBe(0);
    expect(instance.breachedAt).toBeNull();
    expect(instance.completedAt).toBeNull();

    // Reopening resets the clock; it does not stack a second one.
    await expectPgError(
      createSlaInstance(tdb.db, {
        tenantId: org.id,
        requestId: request.id,
        policyId: policy.id,
        policyVersion: 3,
      }),
      '23505',
    );
  });

  it('refuses a clock on another tenant’s request or policy', async () => {
    const mine = await fixture();
    const theirs = await fixture();
    const myPolicy = await createSlaPolicy(tdb.db, { tenantId: mine.org.id });
    const theirPolicy = await createSlaPolicy(tdb.db, { tenantId: theirs.org.id });

    await expectPgError(
      createSlaInstance(tdb.db, {
        tenantId: mine.org.id,
        requestId: theirs.request.id,
        policyId: myPolicy.id,
      }),
      '23503',
    );

    await expectPgError(
      createSlaInstance(tdb.db, {
        tenantId: mine.org.id,
        requestId: mine.request.id,
        policyId: theirPolicy.id,
      }),
      '23503',
    );
  });

  it('refuses an instance whose resolution target precedes its response target', async () => {
    const { org, request } = await fixture();
    const policy = await createSlaPolicy(tdb.db, { tenantId: org.id });
    const start = new Date();

    await expectPgError(
      createSlaInstance(tdb.db, {
        tenantId: org.id,
        requestId: request.id,
        policyId: policy.id,
        startedAt: start,
        responseDueAt: new Date(start.getTime() + 4 * 3_600_000),
        resolutionDueAt: new Date(start.getTime() + 3_600_000),
      }),
      '23514',
    );
  });

  it('keeps the paused total non-negative', async () => {
    const { org, request } = await fixture();
    const policy = await createSlaPolicy(tdb.db, { tenantId: org.id });

    await expectPgError(
      createSlaInstance(tdb.db, {
        tenantId: org.id,
        requestId: request.id,
        policyId: policy.id,
        pausedTotalSeconds: -1,
      }),
      '23514',
    );
  });

  it('cascades a deleted request’s clock away with it', async () => {
    const { org, request } = await fixture();
    const policy = await createSlaPolicy(tdb.db, { tenantId: org.id });
    await createSlaInstance(tdb.db, {
      tenantId: org.id,
      requestId: request.id,
      policyId: policy.id,
    });

    // Foreign keys are what make this true; asserting it catches a future
    // migration that forgets `on delete cascade`.
    await tdb.db.execute(sql`delete from maintenance_requests where id = ${request.id}`);

    const remaining = await tdb.db
      .select()
      .from(slaInstances)
      .where(eq(slaInstances.requestId, request.id));
    expect(remaining).toHaveLength(0);
  });
});
