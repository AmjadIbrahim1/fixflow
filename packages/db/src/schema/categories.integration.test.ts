import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createCategory, createOrganization, expectPgError } from '../../test/factories.js';
import { startTestDatabase, type TestDatabase } from '../../test/helpers/database.js';

import { maintenanceCategories } from './index.js';

/**
 * Schema-level guarantees for the category tree (P5-T1).
 *
 * The *shape* is enforced by the database; the *depth limit* is not (a CHECK
 * cannot see ancestors without a trigger), and that split is deliberate — it is
 * documented in `categories.ts` and tested at the service level in
 * `apps/api/src/modules/categories`.
 */
describe('category schema', () => {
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

  it('allows a root and a child of a root', async () => {
    const org = await createOrganization(tdb.db);

    const root = await createCategory(tdb.db, { tenantId: org.id, nameEn: 'Plumbing' });
    expect(root.parentId).toBeNull();

    const child = await createCategory(tdb.db, {
      tenantId: org.id,
      nameEn: 'Leak',
      parentId: root.id,
    });
    expect(child.parentId).toBe(root.id);
  });

  it('rejects a parent that belongs to another tenant', async () => {
    const orgA = await createOrganization(tdb.db);
    const orgB = await createOrganization(tdb.db);
    const foreignRoot = await createCategory(tdb.db, { tenantId: orgB.id });

    // The composite self-FK is what makes a cross-tenant branch impossible even
    // if the service layer has a bug.
    await expectPgError(
      createCategory(tdb.db, { tenantId: orgA.id, parentId: foreignRoot.id }),
      '23503',
    );
  });

  it('rejects an unknown default priority', async () => {
    const org = await createOrganization(tdb.db);

    await expectPgError(
      createCategory(tdb.db, { tenantId: org.id, defaultPriority: 'urgent' }),
      '23514',
    );
  });

  it('rejects a category that is its own parent', async () => {
    const org = await createOrganization(tdb.db);
    const root = await createCategory(tdb.db, { tenantId: org.id });

    // `id <> parent_id` is a CHECK, so the service can never write a self-loop
    // even if its cycle detection is bypassed by a future caller.
    await expectPgError(
      tdb.db
        .update(maintenanceCategories)
        .set({ parentId: root.id })
        .where(eq(maintenanceCategories.id, root.id)),
      '23514',
    );
  });
});
