import { organizations } from '@fixflow/db';
import { describe, expect, it } from 'vitest';

import { startTestDatabase, type TestDatabase } from './helpers/database.js';

/**
 * Harness isolation (P1-T7).
 *
 * The plan asks for one specific proof: "a test inserts a row and a following
 * test sees an empty table". Every integration suite calls `truncateAll()`
 * between tests, so if isolation silently broke, suites would pass alone and
 * fail together — or worse, pass by reading another test's rows.
 *
 * The suite is ordered deliberately: the writer registers first, the reader
 * second, so the reader observes a table the *writer* filled. Nothing in the
 * writer cleans up, because a test that deletes its own row cannot prove that
 * truncation works.
 */
let tdb: TestDatabase;

describe('test database isolation', () => {
  it('starts with the product schema migrated', { timeout: 180_000 }, async () => {
    tdb = await startTestDatabase();

    const { rows } = await tdb.pool.query<{ exists: boolean }>(
      `select exists (
         select 1 from information_schema.tables
         where table_schema = 'public' and table_name = 'organizations'
       ) as exists`,
    );

    // A container that failed to migrate would make every suite below fail for a
    // reason that looks unrelated to the change under test.
    expect(rows[0]?.exists).toBe(true);
  });

  it('holds a row this test inserts', async () => {
    const [organization] = await tdb.db
      .insert(organizations)
      .values({ name: 'Isolation Writer', slug: 'isolation-writer' })
      .returning();

    expect(organization).toBeDefined();

    const { rows } = await tdb.pool.query<{ count: string }>(
      'select count(*)::text as count from organizations',
    );

    expect(rows[0]?.count).toBe('1');
  });

  it('sees an empty table after truncation, so the previous row did not leak', async () => {
    await tdb.truncateAll();

    const { rows } = await tdb.pool.query<{ count: string }>(
      'select count(*)::text as count from organizations',
    );

    // If this fails, the writer's row survived and every later suite in the same
    // container would be reading a database another test shaped.
    expect(rows[0]?.count).toBe('0');
  });

  it('keeps the migration journal, so a second run does not re-apply migrations', async () => {
    await tdb.truncateAll();

    // Drizzle keeps its journal in the `drizzle` schema, not `public`. Looking in
    // `public` answered "relation does not exist", which would read as a broken
    // migration pipeline rather than a query aimed at the wrong schema.
    const { rows } = await tdb.pool.query<{ count: string }>(
      'select count(*)::text as count from drizzle.__drizzle_migrations',
    );

    expect(Number(rows[0]?.count)).toBeGreaterThan(0);
  });

  it('keeps the permissions catalogue, which is seed data rather than tenant data', async () => {
    await tdb.truncateAll();

    const { rows } = await tdb.pool.query<{ count: string }>(
      'select count(*)::text as count from permissions',
    );

    // Seeded by migration and read by the RBAC evaluation; truncating it would
    // make every later `role_permissions` insert fail its foreign key.
    expect(Number(rows[0]?.count)).toBeGreaterThan(0);
  });

  it('hands out the runtime role the RLS policies actually apply to', async () => {
    const { rows } = await tdb.pool.query<{ rolbypassrls: boolean }>(
      `select rolbypassrls from pg_roles where rolname = 'fixflow_app'`,
    );

    // A helper that handed out only the owner connection would make every RLS
    // assertion vacuous while still connecting successfully.
    expect(rows[0]?.rolbypassrls).toBe(false);
    expect(tdb.appConnectionString).toContain('fixflow_app');
  });
});
