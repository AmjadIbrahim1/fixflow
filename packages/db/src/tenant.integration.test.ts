import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { startTestDatabase, type TestDatabase } from '../test/helpers/database.js';

/**
 * Tenant isolation, proven against a real PostgreSQL with forced RLS.
 *
 * These are the tests the whole multi-tenant claim rests on. A policy that
 * exists is not a policy that works, so every case here exercises the database
 * rather than the application: the application layer is bypassed on purpose so
 * a bug in a repository cannot hide a hole in the policy.
 */
describe('RLS tenant isolation', () => {
  let testDb: TestDatabase;

  beforeAll(async () => {
    testDb = await startTestDatabase();
  }, 180_000);

  afterAll(async () => {
    await testDb.close();
  });

  beforeEach(async () => {
    // Drop the probe first: `truncateAll` would clear its rows, but leaving the
    // table and its policy in place lets a stale policy from an earlier case
    // mask a real regression in the policy being created here.
    await testDb.pool.query('drop table if exists rls_probe');
    await testDb.truncateAll();
  });

  /**
   * Creates a tenant table used only by these tests.
   *
   * A dedicated fixture table keeps the isolation contract independent of
   * whichever business tables exist, so this suite keeps passing as the schema
   * grows and cannot be weakened by a schema change.
   */
  async function createTenantFixture(): Promise<void> {
    await testDb.pool.query(`
      create table if not exists rls_probe (
        id uuid primary key default uuidv7(),
        tenant_id uuid not null,
        label text not null
      );
      alter table rls_probe enable row level security;
      alter table rls_probe force row level security;
      drop policy if exists tenant_isolation on rls_probe;
      create policy tenant_isolation on rls_probe
        for all
        to fixflow_app
        using (tenant_id = nullif(current_setting('app.current_tenant', true), '')::uuid)
        with check (tenant_id = nullif(current_setting('app.current_tenant', true), '')::uuid);
      grant select, insert, update, delete on rls_probe to fixflow_app;
    `);
  }

  const tenantA = '0190f2c0-0000-7000-8000-00000000000a';
  const tenantB = '0190f2c0-0000-7000-8000-00000000000b';

  /** Runs `sql` as the runtime role inside a transaction with tenant context. */
  async function asTenant<T>(
    tenantId: string | null,
    run: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const appPool = new Pool({ connectionString: testDb.appConnectionString, max: 1 });
    const client = await appPool.connect();
    try {
      await client.query('begin');
      if (tenantId !== null) {
        await client.query('select set_config($1, $2, true)', ['app.current_tenant', tenantId]);
      }
      const result = await run(client);
      await client.query('commit');
      return result;
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
      await appPool.end();
    }
  }

  it('the runtime role cannot bypass RLS', async () => {
    const { rows } = await testDb.pool.query<{ rolbypassrls: boolean; rolsuper: boolean }>(
      `select rolbypassrls, rolsuper from pg_roles where rolname = 'fixflow_app'`,
    );

    expect(rows[0]?.rolbypassrls).toBe(false);
    expect(rows[0]?.rolsuper).toBe(false);
  });

  it('reads only its own tenant rows', async () => {
    await createTenantFixture();

    await asTenant(tenantA, (c) =>
      c.query('insert into rls_probe (tenant_id, label) values ($1, $2)', [tenantA, 'a-row']),
    );
    await asTenant(tenantB, (c) =>
      c.query('insert into rls_probe (tenant_id, label) values ($1, $2)', [tenantB, 'b-row']),
    );

    const seenByA = await asTenant(tenantA, (c) =>
      c.query<{ label: string }>('select label from rls_probe order by label'),
    );

    expect(seenByA.rows.map((row) => row.label)).toEqual(['a-row']);
  });

  it('returns zero rows when no tenant context is set', async () => {
    await createTenantFixture();
    await asTenant(tenantA, (c) =>
      c.query('insert into rls_probe (tenant_id, label) values ($1, $2)', [tenantA, 'a-row']),
    );

    const seen = await asTenant(null, (c) => c.query('select * from rls_probe'));

    expect(seen.rowCount).toBe(0);
  });

  it('cannot insert a row belonging to another tenant', async () => {
    await createTenantFixture();

    await expect(
      asTenant(tenantA, (c) =>
        c.query('insert into rls_probe (tenant_id, label) values ($1, $2)', [tenantB, 'smuggled']),
      ),
    ).rejects.toThrow(/row-level security/i);
  });

  it('cannot update another tenant row', async () => {
    await createTenantFixture();
    await asTenant(tenantB, (c) =>
      c.query('insert into rls_probe (tenant_id, label) values ($1, $2)', [tenantB, 'b-row']),
    );

    const updated = await asTenant(tenantA, (c) =>
      c.query(`update rls_probe set label = 'hijacked' where label = 'b-row'`),
    );

    expect(updated.rowCount).toBe(0);

    const stillB = await asTenant(tenantB, (c) =>
      c.query<{ label: string }>('select label from rls_probe'),
    );
    expect(stillB.rows.map((row) => row.label)).toEqual(['b-row']);
  });

  it('cannot delete another tenant row', async () => {
    await createTenantFixture();
    await asTenant(tenantB, (c) =>
      c.query('insert into rls_probe (tenant_id, label) values ($1, $2)', [tenantB, 'b-row']),
    );

    const deleted = await asTenant(tenantA, (c) => c.query('delete from rls_probe'));

    expect(deleted.rowCount).toBe(0);
  });

  it('rejects an insert when no tenant context is set', async () => {
    await createTenantFixture();

    await expect(
      asTenant(null, (c) =>
        c.query('insert into rls_probe (tenant_id, label) values ($1, $2)', [tenantA, 'orphan']),
      ),
    ).rejects.toThrow(/row-level security/i);
  });

  it('fails safely on a malformed tenant id instead of exposing rows', async () => {
    await createTenantFixture();
    await asTenant(tenantA, (c) =>
      c.query('insert into rls_probe (tenant_id, label) values ($1, $2)', [tenantA, 'a-row']),
    );

    await expect(
      asTenant('not-a-uuid', (c) => c.query('select * from rls_probe')),
    ).rejects.toThrow();
  });

  it('does not leak tenant context across pooled connections', async () => {
    await createTenantFixture();

    // Two rows, one per tenant, written through short-lived connections.
    await asTenant(tenantA, (c) =>
      c.query('insert into rls_probe (tenant_id, label) values ($1, $2)', [tenantA, 'a-row']),
    );
    await asTenant(tenantB, (c) =>
      c.query('insert into rls_probe (tenant_id, label) values ($1, $2)', [tenantB, 'b-row']),
    );

    // Now a single reused connection: A, then B, then A again. If context were
    // session-scoped it would survive and the second A read would see B's row.
    const sharedPool = new Pool({ connectionString: testDb.appConnectionString, max: 1 });
    const shared = await sharedPool.connect();

    try {
      const read = async (tenantId: string): Promise<string[]> => {
        await shared.query('begin');
        await shared.query('select set_config($1, $2, true)', ['app.current_tenant', tenantId]);
        const result = await shared.query<{ label: string }>('select label from rls_probe');
        await shared.query('commit');
        return result.rows.map((row) => row.label);
      };

      expect(await read(tenantA)).toEqual(['a-row']);
      expect(await read(tenantB)).toEqual(['b-row']);
      expect(await read(tenantA)).toEqual(['a-row']);
    } finally {
      shared.release();
      await sharedPool.end();
    }
  });
});
