import { readDiscoveryRole, type Database, type DiscoveryRole } from '@fixflow/db';

/**
 * The privilege the worker's cross-tenant scans actually need (P13-T18, F8 of
 * the final audit).
 *
 * Every tenant table is `FORCE ROW LEVEL SECURITY`, which applies to the table
 * owner too. A discovery connection without BYPASSRLS therefore does not fail:
 * its scans return zero rows, the reminder/SLA/preventive sweeps silently skip
 * every tenant, and the only symptom is work that never happens. That is the
 * worst failure shape in the system, so it is checked at startup instead.
 */
export type { DiscoveryRole };

/** The reason a discovery connection cannot see every tenant, or null when it can. */
export function discoveryRoleProblem(role: DiscoveryRole): string | null {
  if (role.superuser || role.bypassesRls) return null;
  return (
    `the discovery connection runs as "${role.role}", which is neither superuser nor BYPASSRLS. ` +
    'Under FORCE ROW LEVEL SECURITY every cross-tenant scan will return no rows, so the ' +
    'reminder, SLA, preventive and retention sweeps would silently skip all tenants. ' +
    'Point DATABASE_URL_DISCOVERY at the fixflow_discovery role created by `pnpm db:migrate` ' +
    '(or the equivalent BYPASSRLS role) and restart the worker.'
  );
}

/** Reads the current connection's privileges and refuses to boot if they cannot see tenants. */
export async function assertDiscoveryRole(db: Database): Promise<DiscoveryRole> {
  const row = await readDiscoveryRole(db);
  if (row === undefined) {
    throw new Error("could not read the discovery connection's role attributes from pg_roles");
  }

  const problem = discoveryRoleProblem(row);
  if (problem !== null) throw new Error(problem);

  return row;
}
