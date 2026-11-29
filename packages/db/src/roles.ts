import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { config as loadDotenv } from 'dotenv';
import { Pool } from 'pg';

/**
 * Creates the database roles and their grants.
 *
 * `migrate.ts` runs these files too, so this is not the path a fresh database
 * takes — it exists for the two cases the migrator cannot serve:
 *
 *  - An environment where the schema is already migrated and only the grants
 *    need re-applying (a role recreated by hand, a new reporting user).
 *  - A deploy where DDL is handled elsewhere, and this step is run alone by an
 *    operator with just enough privilege.
 *
 * It applies only `sql/000_roles.sql`, deliberately: `001_uuidv7.sql` is part of
 * the schema, and mixing the two would make this script a hidden half-migration.
 *
 * Files are idempotent (`IF NOT EXISTS`, `ALTER ROLE ... NOBYPASSRLS` on every
 * run), so re-running is the intended behaviour rather than an accident.
 */
const here = dirname(fileURLToPath(import.meta.url));

async function main(): Promise<void> {
  const envPath = join(here, '..', '..', '..', '.env');
  loadDotenv({ path: envPath, quiet: true });

  const connectionString = process.env['DATABASE_URL'];
  if (!connectionString) {
    throw new Error('DATABASE_URL is required to create roles');
  }

  const sql = readFileSync(join(here, '..', 'sql', '000_roles.sql'), 'utf8');
  const pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 10_000 });

  try {
    await pool.query(sql);

    // Read back what was granted rather than trusting the script: a role that
    // exists but still carries BYPASSRLS would make every tenant policy
    // decorative, and that is invisible from an "ok" log line.
    const { rows } = await pool.query<{
      rolname: string;
      rolsuper: boolean;
      rolbypassrls: boolean;
    }>(
      `select rolname, rolsuper, rolbypassrls
         from pg_roles
        where rolname in ('fixflow_app', 'fixflow_readonly')
        order by rolname`,
    );

    for (const row of rows) {
      if (row.rolsuper || row.rolbypassrls) {
        throw new Error(
          `${row.rolname} has elevated attributes (superuser=${String(row.rolsuper)}, bypassrls=${String(row.rolbypassrls)}); RLS would not apply`,
        );
      }
    }

    console.warn(
      `[roles] applied; verified ${rows.map((row) => row.rolname).join(', ') || 'no roles'}`,
    );
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error('[roles] failed:', error);
  process.exit(1);
});
