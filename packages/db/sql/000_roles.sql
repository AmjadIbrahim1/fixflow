-- ---------------------------------------------------------------------------
-- FixFlow database roles.
--
-- Run once per database, as a superuser (or the database owner), BEFORE any
-- migration. Idempotent: safe to re-run.
--
-- The split matters for tenant isolation:
--   fixflow_owner  owns the schema, runs migrations. Never used at runtime.
--   fixflow_app    the runtime role. NOSUPERUSER + NOBYPASSRLS + not the owner,
--                  so FORCE ROW LEVEL SECURITY actually applies to it.
--   fixflow_readonly  optional reporting role; read-only on tenant tables.
--
-- A superuser or a role with BYPASSRLS ignores RLS entirely, which would make
-- every tenant policy decorative. That is why the runtime role is created
-- explicitly with those attributes off rather than relying on defaults.
-- ---------------------------------------------------------------------------

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fixflow_app') THEN
    CREATE ROLE fixflow_app LOGIN PASSWORD 'fixflow_dev_password';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fixflow_readonly') THEN
    CREATE ROLE fixflow_readonly LOGIN PASSWORD 'fixflow_dev_password';
  END IF;
END
$$;

-- Enforce the security attributes every run, in case a role already existed
-- with different settings (an older database, or a manual change).
ALTER ROLE fixflow_app NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
ALTER ROLE fixflow_readonly NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;

-- Runtime role: DML on everything, but no DDL. Migrations stay with the owner.
GRANT USAGE ON SCHEMA public TO fixflow_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO fixflow_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO fixflow_app;

-- Reporting role: reads only.
GRANT USAGE ON SCHEMA public TO fixflow_readonly;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO fixflow_readonly;
GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO fixflow_readonly;

-- Objects created by later migrations must inherit the same grants, otherwise
-- the app role loses access to every table added after this script runs.
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO fixflow_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO fixflow_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT ON TABLES TO fixflow_readonly;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT ON SEQUENCES TO fixflow_readonly;

-- The app must be able to create objects only if it is explicitly granted, so
-- revoke any inherited CREATE on the public schema.
REVOKE CREATE ON SCHEMA public FROM fixflow_app;
REVOKE CREATE ON SCHEMA public FROM fixflow_readonly;
