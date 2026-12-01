/**
 * CSV generation for exports (P9-T3).
 *
 * Lives in `shared` because two processes write exports and both must escape the
 * same way: the API streams small exports inline, and the worker writes the large
 * ones to storage. A second copy of this rule is a second copy that can drift, and
 * the drift is a spreadsheet executing a resident's title on a manager's machine.
 *
 * The three concerns are deliberately separate:
 *
 *   1. **Formulas** — a cell that a spreadsheet would evaluate (`= + - @`, after
 *      leading whitespace) is prefixed with an apostrophe. Edge Q96: escape at
 *      export time only, never at rest.
 *   2. **CSV syntax** — commas, quotes and newlines are quoted per RFC 4180.
 *   3. **Encoding** — one UTF-8 BOM so Excel on Windows reads Arabic correctly.
 */

/**
 * The row cap (edgeCases §15, Q95).
 *
 * Not a resource limit — a correctness statement. Above this, the answer is a
 * background job and a mailed link, because a hundred thousand rows must not be
 * built in a request handler while somebody waits.
 */
export const MAX_EXPORT_ROWS = 100_000;

/**
 * Leading characters a spreadsheet treats as the start of a formula.
 *
 * `\t` and `\r` are included because Excel strips leading whitespace before it
 * decides, so `\t=cmd` is every bit as live as `=cmd`. Guarding only the four
 * visible characters would look correct in a test and fail in Excel.
 */
const RISKY_LEAD = /^[\s]*[=+\-@]/;

/**
 * Whether a text value would be evaluated as a formula.
 *
 * Exported because the integration test asserts the *decision*, not only the
 * output: a test that only checked strings would pass with the wrong predicate.
 */
export function isRiskyCell(value: string): boolean {
  if (value === '') return false;
  // An already-escaped value is not risky a second time — otherwise every export
  // of an exported file would add another apostrophe.
  if (value.startsWith("'")) return false;
  return RISKY_LEAD.test(value);
}

/**
 * Neutralises a spreadsheet formula without changing the visible text.
 *
 * The apostrophe makes Excel store the cell as text and does not appear in the
 * cell. Idempotent, so an escaped value survives a round trip through the exporter.
 */
export function escapeFormula(value: string): string {
  return isRiskyCell(value) ? `'${value}` : value;
}

/** Anything a caller may put in a cell. Numbers are data, never formulas. */
export type CsvValue = string | number | Date | null | undefined;

/**
 * One cell, ready to join.
 *
 * The order is load-bearing: the formula guard applies to **text only** (a
 * negative number is data, and prefixing it would turn `-5` into a string that
 * breaks every sum in the file), then the CSV quoting applies to whatever the
 * guard produced.
 */
export function csvCell(value: CsvValue): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return quote(value.toISOString());
  if (typeof value === 'number') return quote(Number.isFinite(value) ? String(value) : '');

  return quote(escapeFormula(value));
}

/** RFC 4180 quoting: only when the field would otherwise be misread. */
function quote(value: string): string {
  if (!/[",\r\n]/.test(value)) return value;
  return `"${value.replace(/"/g, '""')}"`;
}

/** One row, CRLF-terminated as RFC 4180 requires (Excel's preferred reader). */
export function csvRow(values: readonly CsvValue[]): string {
  return `${values.map(csvCell).join(',')}\r\n`;
}

/**
 * The bytes a CSV file must begin with.
 *
 * An export opened in Excel on Windows without this is read as the system
 * codepage: Arabic titles become mojibake, which is the difference between an
 * export that works for the target user and one that does not.
 */
export function csvStreamHeader(): string {
  return '\uFEFF';
}

/** Header line plus BOM, which is what every export starts with. */
export function csvHeader(columns: readonly string[]): string {
  return csvStreamHeader() + csvRow(columns);
}
