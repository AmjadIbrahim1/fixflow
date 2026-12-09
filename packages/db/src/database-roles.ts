import type { Pool } from 'pg';

/**
 * Database roles and their grants (security, 2026-11-29 audit).
 *
 * This used to be `sql/000_roles.sql`, which created both login roles with the
 * literal password `fixflow_dev_password`. `migrate` runs that file on **every**
 * deploy, so a fresh production database came up with a reachable runtime role
 * whose password is published in the repository. The password now comes from the
 * environment, and a production run refuses the documented development value.
 *
 * It lives in TypeScript rather than SQL for one reason: `CREATE ROLE … PASSWORD`
 * is DDL, which takes no bind parameters, so the only safe way to build it is to
 * quote the value in one place that knows how. Doing that with `format('%L')`
 * inside a `DO` block is possible but then the password has to reach the block
 * through a session setting — a second, easily-forgotten path. A single
 * `quoteLiteral` here is smaller and testable.
 *
 * The three roles, and why the split is the whole of tenant isolation:
 *
 *  - `fixflow_owner` — owns the schema and runs migrations. Never used at runtime.
 *  - `fixflow_app`   — the runtime role. `NOSUPERUSER` + `NOBYPASSRLS` + not the
 *    owner, so `FORCE ROW LEVEL SECURITY` actually applies to it.
 *  - `fixflow_readonly` — reporting. `NOLOGIN` unless an operator sets a password,
 *    and **no table privileges at all** until P9 grants them per table: it used to
 *    hold `SELECT` on everything, which included `users.password_hash` and
 *    `auth_tokens.token_hash`.
 */

/** The documented development password. Refused when `NODE_ENV=production`. */
export const DEVELOPMENT_ROLE_PASSWORD = 'fixflow_dev_password';

export interface DatabaseRoleOptions {
  /** Password for the runtime role. Required: there is no default on purpose. */
  appPassword: string;
  /**
   * Password for the reporting role. Omitted means `NOLOGIN` — the role exists so
   * grants have a target, but nothing can connect as it.
   */
  readonlyPassword?: string;
  /**
   * Password for the worker's cross-tenant discovery role (P13-T4 / §24.6).
   *
   * Omitted means `NOLOGIN` and no BYPASSRLS. With a password the role may log in
   * and bypass RLS, because the discovery queries read FORCE-protected tables
   * without a tenant context. It holds SELECT on the five discovery tables and
   * nothing else: this is deliberately not the owner connection.
   */
  discoveryPassword?: string;
  /** Refuse the development password. Set from `NODE_ENV === 'production'`. */
  production?: boolean;
}

/** Doubles single quotes, which is the whole of a PostgreSQL string literal. */
export function quoteLiteral(value: string): string {
  if (value.includes('\u0000')) {
    throw new Error('a SQL string literal cannot contain a NUL byte');
  }
  return `'${value.replaceAll("'", "''")}'`;
}

/** The three roles this script owns. Interpolated into DDL as identifiers. */
type RoleName = 'fixflow_app' | 'fixflow_readonly' | 'fixflow_discovery';

/**
 * Demotes a role that a restore or a hand-edit left superuser.
 *
 * `NOSUPERUSER` is the one attribute a managed PostgreSQL refuses to a non-superuser
 * **even when the value would not change**: PostgreSQL requires the SUPERUSER
 * attribute merely to *mention* it, so `ALTER ROLE … NOSUPERUSER` raises `42501` on
 * Neon, whose project owner is not a superuser, although a freshly created role is
 * already `NOSUPERUSER`. Emitting it unconditionally is what stopped the first Neon
 * migration, so the statement is now guarded.
 *
 * The invariant survives: a role that is already not superuser is left alone, and a
 * role that *is* one is either demoted or the run fails loudly. Failing is the only
 * acceptable outcome there — a superuser runtime role makes every RLS policy
 * decorative, which is the exact failure this attribute exists to prevent.
 */
function demoteSuperuser(role: RoleName): string {
  return `DO $$
     BEGIN
       IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${role}' AND rolsuper) THEN
         EXECUTE 'ALTER ROLE ${role} NOSUPERUSER';
       END IF;
     END
     $$;`;
}

/**
 * Builds the statements that create and grant the roles.
 *
 * Exported so the tests can assert the *statements* (including the quoting of a
 * hostile password) without a database, and so the integration suite can prove the
 * resulting privileges on a real one.
 */
export function databaseRoleStatements(options: DatabaseRoleOptions): string[] {
  const appPassword = options.appPassword;

  if (appPassword.trim() === '') {
    throw new Error('APP_ROLE_PASSWORD is required: the runtime role has no default password');
  }
  if (options.production === true && appPassword === DEVELOPMENT_ROLE_PASSWORD) {
    throw new Error(
      'APP_ROLE_PASSWORD is the documented development value; refusing to create a production role with a published password',
    );
  }
  if (options.production === true && options.discoveryPassword === DEVELOPMENT_ROLE_PASSWORD) {
    throw new Error(
      'DISCOVERY_ROLE_PASSWORD is the documented development value; refusing to create a production role with a published password',
    );
  }

  const statements: string[] = [
    // Roles are created without a password first, so an existing role is never
    // left untouched because of a `IF NOT EXISTS` short-circuit.
    `DO $$
     BEGIN
       IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fixflow_app') THEN
         CREATE ROLE fixflow_app LOGIN;
       END IF;
       IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fixflow_readonly') THEN
         CREATE ROLE fixflow_readonly NOLOGIN;
       END IF;
       IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fixflow_discovery') THEN
         CREATE ROLE fixflow_discovery NOLOGIN;
       END IF;
     END
     $$;`,
    // Attributes are enforced on every run: a role recreated by hand or restored
    // from a dump must not keep a BYPASSRLS it acquired elsewhere. SUPERUSER is
    // enforced by the guarded demotion above, because it cannot be named here.
    demoteSuperuser('fixflow_app'),
    `ALTER ROLE fixflow_app WITH LOGIN NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD ${quoteLiteral(appPassword)};`,
  ];

  statements.push(
    demoteSuperuser('fixflow_readonly'),
    options.readonlyPassword === undefined || options.readonlyPassword === ''
      ? 'ALTER ROLE fixflow_readonly WITH NOLOGIN NOBYPASSRLS NOCREATEDB NOCREATEROLE;'
      : `ALTER ROLE fixflow_readonly WITH LOGIN NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD ${quoteLiteral(options.readonlyPassword)};`,
  );

  const discoveryPassword = options.discoveryPassword ?? '';
  statements.push(
    demoteSuperuser('fixflow_discovery'),
    discoveryPassword === ''
      ? 'ALTER ROLE fixflow_discovery WITH NOLOGIN NOBYPASSRLS NOCREATEDB NOCREATEROLE;'
      : `ALTER ROLE fixflow_discovery WITH LOGIN BYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD ${quoteLiteral(discoveryPassword)};`,
  );

  statements.push(
    // Runtime role: DML on tenant data, no DDL, and **no writes to the permission
    // catalogue** — the schema says those rows come from migration only, so a
    // statement injected through the API could otherwise mint a capability.
    'GRANT USAGE ON SCHEMA public TO fixflow_app;',
    'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO fixflow_app;',
    'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO fixflow_app;',
    // Conditional: the catalogue does not exist until migration 0002, and this
    // script also runs before any migration. `applyDatabaseRoles` is idempotent and
    // is called again after migrating, which is when the revoke takes effect for
    // real — `ALTER DEFAULT PRIVILEGES` would otherwise grant DML on the table the
    // migration creates.
    `DO $$
     BEGIN
       IF to_regclass('public.permissions') IS NOT NULL THEN
         REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
           ON TABLE public.permissions FROM fixflow_app;
       END IF;
     END
     $$;`,

    // Reporting role: the schema is its target, but it holds nothing yet. Grants
    // arrive with the reports that need them (P9), table by table.
    'GRANT USAGE ON SCHEMA public TO fixflow_readonly;',
    'REVOKE ALL ON ALL TABLES IN SCHEMA public FROM fixflow_readonly;',
    'REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM fixflow_readonly;',

    /**
     * Discovery role (P13-T4 / §24.6): SELECT on exactly the tables the worker's
     * cross-tenant discovery reads, and no writes.
     *
     * The guard matters because this script also runs **before** migrations, when
     * the tables do not exist yet. It is re-applied after migrating, which is when
     * this grant takes effect. A discovery query that starts reading a new table
     * must add it here — otherwise the worker fails closed with `permission denied`
     * rather than silently scanning one tenant.
     */
    'GRANT USAGE ON SCHEMA public TO fixflow_discovery;',
    `DO $$
     BEGIN
       IF to_regclass('public.organizations') IS NOT NULL THEN
         GRANT SELECT ON TABLE
           public.organizations,
           public.work_orders,
           public.work_order_assignments,
           public.maintenance_requests,
           public.sla_instances
         TO fixflow_discovery;
       END IF;
     END
     $$;`,
    'REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA public FROM fixflow_discovery;',
    'REVOKE CREATE ON SCHEMA public FROM fixflow_discovery;',

    // Objects created by later migrations inherit the same grants, or the runtime
    // role would lose access to every table added after this ran.
    `ALTER DEFAULT PRIVILEGES IN SCHEMA public
       GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO fixflow_app;`,
    `ALTER DEFAULT PRIVILEGES IN SCHEMA public
       GRANT USAGE, SELECT ON SEQUENCES TO fixflow_app;`,

    // No DDL for either role, and nothing inherited from PUBLIC.
    'REVOKE CREATE ON SCHEMA public FROM fixflow_app;',
    'REVOKE CREATE ON SCHEMA public FROM fixflow_readonly;',
    'REVOKE CREATE ON SCHEMA public FROM PUBLIC;',
  );

  return statements;
}

/**
 * Applies the roles and grants through one connection. Idempotent.
 *
 * Called **before** migrations (to create the roles) and **again after** them: the
 * permission catalogue is created by a migration, and `ALTER DEFAULT PRIVILEGES`
 * grants the runtime role DML on every new table — including that one. The second
 * pass is what actually removes the write it was just handed.
 */
export async function applyDatabaseRoles(pool: Pool, options: DatabaseRoleOptions): Promise<void> {
  for (const statement of databaseRoleStatements(options)) {
    await pool.query(statement);
  }
}
