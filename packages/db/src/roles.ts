import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { config as loadDotenv } from 'dotenv';
import { Pool } from 'pg';

import { applyDatabaseRoles, DEVELOPMENT_ROLE_PASSWORD } from './database-roles.js';

/**
 * Re-applies the database roles and their grants.
 *
 * `migrate.ts` runs this too, so this is not the path a fresh database takes — it
 * exists for the two cases the migrator cannot serve:
 *
 *  - An environment where the schema is already migrated and only the grants need
 *    re-applying (a role recreated by hand, a widened grant to undo).
 *  - A deploy where DDL is handled elsewhere, and this step is run alone by an
 *    operator with just enough privilege.
 *
 * The read-back at the end is the point of the script: a role that exists but still
 * carries `BYPASSRLS`, or that can still write the permission catalogue, would make
 * a security claim false while printing "ok". It verifies the privileges it just
 * wrote instead of trusting them.
 */
const here = dirname(fileURLToPath(import.meta.url));

interface RoleRow {
  rolname: string;
  rolsuper: boolean;
  rolbypassrls: boolean;
  rolcanlogin: boolean;
}

async function main(): Promise<void> {
  const envPath = join(here, '..', '..', '..', '.env');
  loadDotenv({ path: envPath, quiet: true });

  const connectionString = process.env['DATABASE_URL'];
  if (!connectionString) {
    throw new Error('DATABASE_URL is required to create roles');
  }

  const appPassword = process.env['APP_ROLE_PASSWORD'] ?? '';
  if (appPassword === '') {
    throw new Error(
      'APP_ROLE_PASSWORD is required to create the runtime database role. Generate one and put it in .env (never in git).',
    );
  }
  const discoveryPassword = process.env['DISCOVERY_ROLE_PASSWORD'] ?? '';

  const pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 10_000 });

  try {
    await applyDatabaseRoles(pool, {
      appPassword,
      ...(process.env['READONLY_ROLE_PASSWORD'] === undefined
        ? {}
        : { readonlyPassword: process.env['READONLY_ROLE_PASSWORD'] }),
      ...(discoveryPassword === '' ? {} : { discoveryPassword }),
      production: process.env['NODE_ENV'] === 'production',
    });

    const { rows } = await pool.query<RoleRow>(
      `select rolname, rolsuper, rolbypassrls, rolcanlogin
         from pg_roles
        where rolname in ('fixflow_app', 'fixflow_readonly', 'fixflow_discovery')
        order by rolname`,
    );

    const app = rows.find((row) => row.rolname === 'fixflow_app');
    if (app === undefined) throw new Error('fixflow_app was not created');
    if (app.rolsuper || app.rolbypassrls) {
      throw new Error(
        `fixflow_app has elevated attributes (superuser=${String(app.rolsuper)}, bypassrls=${String(app.rolbypassrls)}); RLS would not apply`,
      );
    }

    const discovery = rows.find((row) => row.rolname === 'fixflow_discovery');
    if (discovery === undefined) throw new Error('fixflow_discovery was not created');
    if (discovery.rolsuper) {
      throw new Error('fixflow_discovery must never be a superuser');
    }
    if (discoveryPassword !== '') {
      if (!discovery.rolcanlogin || !discovery.rolbypassrls) {
        throw new Error(
          `fixflow_discovery must LOGIN BYPASSRLS when a password is set (canlogin=${String(discovery.rolcanlogin)}, bypassrls=${String(discovery.rolbypassrls)})`,
        );
      }
    } else if (discovery.rolbypassrls) {
      throw new Error(
        'fixflow_discovery still has BYPASSRLS while no DISCOVERY_ROLE_PASSWORD is configured',
      );
    }

    // The discovery role reads the worker's five cross-tenant tables, never the
    // credential tables. A grant on users/auth_tokens is a credential dump.
    const { rows: leaked } = await pool.query<{ table_name: string }>(
      `select table_name
         from information_schema.role_table_grants
        where grantee = 'fixflow_discovery'
          and table_schema = 'public'
          and table_name in ('users', 'auth_tokens')`,
    );
    if (leaked.length > 0) {
      throw new Error(
        `fixflow_discovery can read ${leaked.map((row) => row.table_name).join(', ')}; it needs only the discovery tables`,
      );
    }

    // A runtime role that can write the permission catalogue can mint a capability.
    const { rows: writable } = await pool.query<{ privilege_type: string }>(
      `select privilege_type
         from information_schema.role_table_grants
        where grantee = 'fixflow_app'
          and table_schema = 'public'
          and table_name = 'permissions'
          and privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE')`,
    );
    if (writable.length > 0) {
      throw new Error(
        `fixflow_app can write the permission catalogue (${writable
          .map((row) => row.privilege_type)
          .join(', ')}); grants come from migration only`,
      );
    }

    // The reporting role holds nothing until a report needs it: it used to read
    // `users` and `auth_tokens`, which is a credential dump for whoever held it.
    const { rows: readable } = await pool.query<{ table_name: string }>(
      `select table_name
         from information_schema.role_table_grants
        where grantee = 'fixflow_readonly'
          and table_schema = 'public'`,
    );
    if (readable.length > 0) {
      throw new Error(
        `fixflow_readonly still holds table privileges (${readable
          .map((row) => row.table_name)
          .join(', ')}); grant reporting tables explicitly`,
      );
    }

    // Neither role may create objects in the schema the owner manages.
    const { rows: creators } = await pool.query<{ rolname: string }>(
      `select r.rolname
         from pg_roles r, aclexplode(coalesce((select nspacl from pg_namespace where nspname = 'public'), '{}'::aclitem[])) a
        where a.grantee = r.oid
          and a.privilege_type = 'CREATE'
          and r.rolname in ('fixflow_app', 'fixflow_readonly')`,
    );
    if (creators.length > 0) {
      throw new Error(
        `${creators.map((row) => row.rolname).join(', ')} can CREATE in schema public`,
      );
    }

    console.warn(
      `[roles] applied; verified ${rows.map((row) => row.rolname).join(', ') || 'no roles'}${
        appPassword === DEVELOPMENT_ROLE_PASSWORD ? ' (development password)' : ''
      }`,
    );
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error('[roles] failed:', error);
  process.exit(1);
});
