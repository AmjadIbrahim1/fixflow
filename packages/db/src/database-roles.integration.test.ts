import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { startTestDatabase, type TestDatabase } from '../test/helpers/database.js';

import { applyDatabaseRoles } from './database-roles.js';

/**
 * The database privileges, on a real database (security audit, 2026-11-29).
 *
 * The unit test proves the statements; this proves the *effect*. Both matter: a
 * grant written correctly but applied to the wrong role, or a `REVOKE` that a
 * later `GRANT ALL` undoes, looks identical from the SQL file.
 */
describe('database role privileges', () => {
  let tdb: TestDatabase;
  let appPool: Pool;

  beforeAll(async () => {
    tdb = await startTestDatabase();
    appPool = new Pool({ connectionString: tdb.appConnectionString, max: 2 });
  }, 180_000);

  afterAll(async () => {
    await appPool.end();
    await tdb.close();
  });

  async function roleAttributes(): Promise<{ rolsuper: boolean; rolbypassrls: boolean }> {
    const { rows } = await tdb.pool.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
      `select rolsuper, rolbypassrls from pg_roles where rolname = 'fixflow_app'`,
    );
    const row = rows[0];
    if (row === undefined) throw new Error('fixflow_app does not exist');
    return row;
  }

  it('creates the runtime role without SUPERUSER or BYPASSRLS', async () => {
    // Either attribute would make every tenant policy decorative.
    expect(await roleAttributes()).toEqual({ rolsuper: false, rolbypassrls: false });
  });

  it('refuses a write to the permission catalogue from the runtime role', async () => {
    // The schema says those rows come from migration only. A runtime role that can
    // insert one can mint a capability, which is escalation by data.
    await expect(
      appPool.query(
        `insert into permissions (key, description) values ('audit.escalation', 'injected')`,
      ),
    ).rejects.toThrow(/permission denied/i);

    await expect(
      appPool.query(`update permissions set description = 'changed' where key = 'request.create'`),
    ).rejects.toThrow(/permission denied/i);
  });

  it('still lets the runtime role read the catalogue and write tenant data', async () => {
    // The REVOKE must narrow writes, not cut the API off: an over-tight grant shows
    // up as "every request fails", which is its own outage.
    const { rows } = await appPool.query<{ count: string }>(
      'select count(*)::text as count from permissions',
    );
    expect(Number(rows[0]?.count)).toBeGreaterThan(0);

    const { rows: writable } = await tdb.pool.query<{ privilege_type: string }>(
      `select privilege_type from information_schema.role_table_grants
        where grantee = 'fixflow_app' and table_schema = 'public' and table_name = 'organizations'
        order by privilege_type`,
    );
    expect(writable.map((row) => row.privilege_type)).toEqual([
      'DELETE',
      'INSERT',
      'SELECT',
      'UPDATE',
    ]);
  });

  it('refuses DDL from the runtime role', async () => {
    await expect(appPool.query('create table audit_probe (id int)')).rejects.toThrow(
      /permission denied/i,
    );
  });

  it('gives the reporting role no table privileges and no way to log in', async () => {
    const { rows: grants } = await tdb.pool.query<{ table_name: string }>(
      `select table_name from information_schema.role_table_grants
        where grantee = 'fixflow_readonly' and table_schema = 'public'`,
    );
    expect(grants).toEqual([]);

    const { rows: login } = await tdb.pool.query<{ rolcanlogin: boolean }>(
      `select rolcanlogin from pg_roles where rolname = 'fixflow_readonly'`,
    );
    expect(login[0]?.rolcanlogin).toBe(false);
  });

  it('applies the same isolation to the role the API connects with', async () => {
    // The end-to-end claim: as `fixflow_app` with no tenant set, a tenant table
    // returns nothing rather than everything.
    const { rows } = await appPool.query<{ count: string }>(
      'select count(*)::text as count from organizations',
    );
    expect(rows[0]?.count).toBe('0');
  });

  it('keeps the discovery role disabled and unable to read credentials by default', async () => {
    const { rows } = await tdb.pool.query<{
      rolcanlogin: boolean;
      rolbypassrls: boolean;
    }>(`select rolcanlogin, rolbypassrls from pg_roles where rolname = 'fixflow_discovery'`);
    expect(rows[0]).toEqual({ rolcanlogin: false, rolbypassrls: false });

    const { rows: users } = await tdb.pool.query<{ privilege_type: string }>(
      `select privilege_type from information_schema.role_table_grants
        where grantee = 'fixflow_discovery' and table_schema = 'public' and table_name = 'users'`,
    );
    expect(users).toEqual([]);
  });

  it('enables a read-only BYPASSRLS discovery role with a password', async () => {
    // P13-T4 / §24.6: the worker's discovery queries have no tenant context, so the
    // role must bypass RLS; it must still be unable to write, and must not read
    // credential tables.
    await applyDatabaseRoles(tdb.pool, {
      appPassword: 'an-app-password-for-this-probe',
      discoveryPassword: 'a-discovery-password',
    });

    const { rows } = await tdb.pool.query<{
      rolcanlogin: boolean;
      rolbypassrls: boolean;
    }>(`select rolcanlogin, rolbypassrls from pg_roles where rolname = 'fixflow_discovery'`);
    expect(rows[0]).toEqual({ rolcanlogin: true, rolbypassrls: true });

    const { rows: grants } = await tdb.pool.query<{ table_name: string; privilege_type: string }>(
      `select table_name, privilege_type from information_schema.role_table_grants
        where grantee = 'fixflow_discovery' and table_schema = 'public'
        order by table_name, privilege_type`,
    );
    expect(grants.map((row) => `${row.table_name}:${row.privilege_type}`)).toEqual([
      'maintenance_requests:SELECT',
      'organizations:SELECT',
      'sla_instances:SELECT',
      'work_order_assignments:SELECT',
      'work_orders:SELECT',
    ]);
  });
});
