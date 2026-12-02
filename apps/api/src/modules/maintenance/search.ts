import { maintenanceRequests, units, type Transaction } from '@fixflow/db';
import { inArray, or, sql, type SQL } from 'drizzle-orm';

/**
 * Arabic-aware search for the request queue (P9-T5).
 *
 * Two halves, one definition:
 *
 *  - the stored side is `maintenance_requests.search_text`, a generated column
 *    holding `normalize_arabic(title || description || code)` — see
 *    `packages/db/sql/search.sql` and the schema;
 *  - the typed side calls the *same SQL function* on the query string, so there is
 *    no TypeScript copy of the folding rules that could drift from the index.
 *
 * The unit label is not on the request row, so matching units are resolved first
 * and their ids are passed to the request condition. The obvious alternative — a
 * `LEFT JOIN units` with `OR normalize_arabic(units.label) ILIKE …` — was
 * measured: at 150 000 requests it forced a parallel sequential scan taking
 * ~820 ms and never touched the trigram index, because an `OR` that spans two
 * relations cannot be answered by an index on either of them. Resolving the small
 * units table first keeps the request predicate indexable (the trigram index is
 * used even under a forced generic plan).
 */

/** Trim the query; an absent or blank one means "no filter", not "match nothing". */
export function normalizeSearchQuery(raw: string | undefined): string | null {
  if (raw === undefined) {
    return null;
  }
  const trimmed = raw.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/**
 * Ids of this tenant's units whose label matches the term.
 *
 * Runs inside the list transaction, so the tenant context (and RLS) is already
 * set. Units are a small, slowly growing table; the trigram index on requests is
 * what the search box is scaling for.
 */
export async function findMatchingUnitIds(tx: Transaction, term: string): Promise<string[]> {
  const needle = sql`('%' || normalize_arabic(${term}) || '%')`;
  const rows = await tx
    .select({ id: units.id })
    .from(units)
    .where(sql`normalize_arabic(${units.label}) ilike ${needle}`);
  return rows.map((row) => row.id);
}

/**
 * The `WHERE` fragment for a search term.
 *
 * The pattern is normalized inside PostgreSQL, so `٢٠٢٤` and `2024` produce the
 * same needle and `احمد` finds «أحمد». `%`/`_` are left literal-to-LIKE on purpose:
 * a wildcard returning many rows is a UI annoyance, not a data leak (RLS still
 * decides which rows exist).
 *
 * When no unit label matched, the condition is the text search alone. That is not
 * a shortcut: an `OR` with an empty `IN` is the cost the planner cannot fold, and
 * dropping it is what lets the trigram index serve the common case.
 */
export function requestSearchCondition(term: string, matchingUnitIds: readonly string[]): SQL {
  const needle = sql`('%' || normalize_arabic(${term}) || '%')`;
  const textMatches = sql`${maintenanceRequests.searchText} ilike ${needle}`;

  if (matchingUnitIds.length === 0) {
    return textMatches;
  }

  const inMatchingUnits = inArray(maintenanceRequests.unitId, [...matchingUnitIds]);
  return or(textMatches, inMatchingUnits) ?? textMatches;
}
