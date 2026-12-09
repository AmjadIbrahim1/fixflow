import { describe, expect, it } from 'vitest';

import {
  databaseRoleStatements,
  DEVELOPMENT_ROLE_PASSWORD,
  quoteLiteral,
} from './database-roles.js';

/**
 * Database roles (security audit, 2026-11-29).
 *
 * These are statement-level tests: they prove what the script *would* run without
 * a database, which is where the two published-password bugs lived. The resulting
 * privileges are proved against a real PostgreSQL in
 * `database-roles.integration.test.ts`.
 */
describe('databaseRoleStatements', () => {
  const sql = databaseRoleStatements({ appPassword: 'a-long-generated-password' }).join('\n');

  it('never contains a literal password that is not the configured one', () => {
    expect(sql).not.toContain(DEVELOPMENT_ROLE_PASSWORD);
    expect(sql).toContain("PASSWORD 'a-long-generated-password'");
  });

  it('keeps the runtime role unable to bypass row-level security', () => {
    // A role with BYPASSRLS makes every tenant policy decorative. The attribute is
    // set explicitly on every run, so a role restored from a dump cannot keep one.
    expect(sql).toMatch(/ALTER ROLE fixflow_app WITH LOGIN NOBYPASSRLS/);
  });

  it('never names NOSUPERUSER outside a guarded demotion', () => {
    // PostgreSQL requires the SUPERUSER attribute merely to *mention* it, so a bare
    // `ALTER ROLE … NOSUPERUSER` answers 42501 on a managed provider whose owner is
    // not a superuser — Neon's project owner is not — even though a freshly created
    // role is already NOSUPERUSER. That is what stopped the first Neon migration.
    expect(sql).not.toMatch(/ALTER ROLE \w+ WITH [^;]*NOSUPERUSER/);

    // The demotion still runs, but only for a role that is actually superuser.
    expect(sql).toContain('AND rolsuper) THEN');
    for (const role of ['fixflow_app', 'fixflow_readonly', 'fixflow_discovery']) {
      expect(sql).toContain(`EXECUTE 'ALTER ROLE ${role} NOSUPERUSER'`);
    }
  });

  it('revokes writes on the permission catalogue from the runtime role', () => {
    // Conditional on the table existing: this script also runs before migration
    // 0002 creates the catalogue, and the revoke is re-applied after migrating.
    const flat = sql.replace(/\s+/g, ' ');

    expect(flat).toContain("to_regclass('public.permissions') IS NOT NULL");
    expect(flat).toMatch(
      /REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE public\.permissions FROM fixflow_app/,
    );
  });

  it('gives the reporting role no table privileges at all', () => {
    // It used to hold SELECT on every table, which included password hashes and
    // token hashes. Grants arrive per table with the reports that need them.
    expect(sql).toMatch(/REVOKE ALL ON ALL TABLES IN SCHEMA public FROM fixflow_readonly/);
    expect(sql).not.toMatch(/GRANT SELECT ON ALL TABLES IN SCHEMA public TO fixflow_readonly/);
  });

  it('leaves the reporting role unable to log in unless a password is supplied', () => {
    expect(sql).toMatch(/ALTER ROLE fixflow_readonly WITH NOLOGIN NOBYPASSRLS/);

    const withPassword = databaseRoleStatements({
      appPassword: 'a-long-generated-password',
      readonlyPassword: 'another-long-password',
    }).join('\n');

    expect(withPassword).toMatch(/ALTER ROLE fixflow_readonly WITH LOGIN NOBYPASSRLS/);
    expect(withPassword).toContain("PASSWORD 'another-long-password'");
  });

  it('keeps the discovery role disabled until a password is configured', () => {
    expect(sql).toMatch(/ALTER ROLE fixflow_discovery WITH NOLOGIN NOBYPASSRLS/);

    const withPassword = databaseRoleStatements({
      appPassword: 'a-long-generated-password',
      discoveryPassword: 'a-discovery-password',
    }).join('\n');

    expect(withPassword).toMatch(/ALTER ROLE fixflow_discovery WITH LOGIN BYPASSRLS/);
    expect(withPassword).toContain("PASSWORD 'a-discovery-password'");
  });

  it('grants the discovery role exactly the five cross-tenant tables, never users', () => {
    const flat = sql.replace(/\s+/g, ' ');

    expect(flat).toContain('GRANT SELECT ON TABLE public.organizations, public.work_orders');
    expect(flat).toContain('public.work_order_assignments');
    expect(flat).toContain('public.maintenance_requests');
    expect(flat).toContain('public.sla_instances');
    expect(flat).toContain('FROM fixflow_discovery');
    expect(sql).not.toMatch(/TO fixflow_discovery[\s\S]*public\.users/);
    expect(sql).toMatch(
      /REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA public FROM fixflow_discovery/,
    );
    expect(sql).toMatch(/REVOKE CREATE ON SCHEMA public FROM fixflow_discovery/);
  });

  it('takes DDL away from every role, including PUBLIC', () => {
    expect(sql).toMatch(/REVOKE CREATE ON SCHEMA public FROM fixflow_app/);
    expect(sql).toMatch(/REVOKE CREATE ON SCHEMA public FROM fixflow_readonly/);
    expect(sql).toMatch(/REVOKE CREATE ON SCHEMA public FROM PUBLIC/);
  });

  it('keeps future tables reachable for the runtime role', () => {
    // Without default privileges the app would lose access to every table added by
    // a later migration, and the failure would look like "the API is broken".
    expect(sql).toMatch(
      /ALTER DEFAULT PRIVILEGES IN SCHEMA public\s+GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO fixflow_app/,
    );
  });

  it('refuses to run without a password', () => {
    expect(() => databaseRoleStatements({ appPassword: '' })).toThrow(/APP_ROLE_PASSWORD/);
    expect(() => databaseRoleStatements({ appPassword: '   ' })).toThrow(/APP_ROLE_PASSWORD/);
  });

  it('refuses the documented development password in production', () => {
    expect(() =>
      databaseRoleStatements({ appPassword: DEVELOPMENT_ROLE_PASSWORD, production: true }),
    ).toThrow(/development value/);

    // Still allowed on a laptop, which is what the template is for.
    expect(() =>
      databaseRoleStatements({ appPassword: DEVELOPMENT_ROLE_PASSWORD, production: false }),
    ).not.toThrow();

    expect(() =>
      databaseRoleStatements({
        appPassword: 'a-long-generated-password',
        discoveryPassword: DEVELOPMENT_ROLE_PASSWORD,
        production: true,
      }),
    ).toThrow(/DISCOVERY_ROLE_PASSWORD/);
  });
});

describe('quoteLiteral', () => {
  it('escapes a quote instead of letting it end the literal', () => {
    // The password is operator-supplied; a `'` in it must not become SQL.
    expect(quoteLiteral("p'ass'word")).toBe("'p''ass''word'");
  });

  it('neutralises an outright injection attempt', () => {
    const quoted = quoteLiteral("x'; DROP TABLE users; --");

    expect(quoted.startsWith("'")).toBe(true);
    expect(quoted.endsWith("'")).toBe(true);
    // Every interior quote is doubled, so nothing can escape the literal.
    expect(quoted).toBe("'x''; DROP TABLE users; --'");
  });

  it('refuses a NUL byte, which no PostgreSQL string can hold', () => {
    expect(() => quoteLiteral('a\u0000b')).toThrow(/NUL/);
  });
});
