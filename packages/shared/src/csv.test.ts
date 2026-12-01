import { describe, expect, it } from 'vitest';

import {
  csvCell,
  csvRow,
  csvStreamHeader,
  escapeFormula,
  isRiskyCell,
  MAX_EXPORT_ROWS,
} from './csv.js';

/**
 * CSV generation and its one security rule (P9-T3, edge Q96).
 *
 * A CSV is not a document, it is a **program** as far as a spreadsheet is
 * concerned: a cell beginning `=`, `+`, `-`, or `@` is evaluated as a formula when
 * the file is opened. A resident who titles a request `=HYPERLINK("http://evil",
  "click")` and a manager who exports the queue have between them built a phishing
  payload that runs on the manager's machine.
 *
 * The rule is **escape at export time, never at rest** (Q96): the stored title must
 * read exactly as the resident typed it, and only the file the manager downloads
 * carries the leading apostrophe. Escaping at write time would corrupt the product's
 * data to protect one output format.
 */
describe('escapeFormula', () => {
  it('prefixes every risky lead character with an apostrophe', () => {
    expect(escapeFormula('=cmd')).toBe("'=cmd");
    expect(escapeFormula('+1+1')).toBe("'+1+1");
    expect(escapeFormula('-2+3')).toBe("'-2+3");
    expect(escapeFormula('@SUM(A1)')).toBe("'@SUM(A1)");
  });

  it('leaves ordinary text alone, including a negative number written as text', () => {
    expect(escapeFormula('Leaking pipe')).toBe('Leaking pipe');
    expect(escapeFormula('A-101')).toBe('A-101');
    expect(escapeFormula('سباكة')).toBe('سباكة');
    expect(escapeFormula('')).toBe('');
  });

  it('only guards the first character, not every occurrence', () => {
    // `a=b` is not a formula; escaping the interior `=` would corrupt the cell and
    // teach nobody anything about the one position that matters.
    expect(escapeFormula('a=b')).toBe('a=b');
    expect(escapeFormula('x=y=z')).toBe('x=y=z');
  });

  it('guards a leading tab or carriage return too, which Excel strips', () => {
    // Excel discards leading whitespace before deciding, so `\t=cmd` is a live
    // formula. Guarding only the four visible characters would miss it.
    expect(isRiskyCell('\t=cmd')).toBe(true);
    expect(escapeFormula('\t=cmd')).toBe("'\t=cmd");
  });

  it('is idempotent on its own output', () => {
    // Exporting an already-escaped value must not produce `''=cmd`: the apostrophe
    // would become visible text in the spreadsheet, and a second export would add
    // another one every time.
    const once = escapeFormula('=cmd');
    expect(escapeFormula(once)).toBe(once);
    expect(escapeFormula("'already")).toBe("'already");
  });
});

describe('csvCell', () => {
  it('quotes a value containing a comma, a quote, or a newline', () => {
    expect(csvCell('Nile Tower, Block A')).toBe('"Nile Tower, Block A"');
    expect(csvCell('He said "no"')).toBe('"He said ""no"""');
    expect(csvCell('line one\nline two')).toBe('"line one\nline two"');
  });

  it('does not quote a value that needs no quoting', () => {
    expect(csvCell('REQ-000001')).toBe('REQ-000001');
    expect(csvCell('سباكة')).toBe('سباكة');
  });

  it('escapes the formula before it decides whether to quote', () => {
    // The order matters: quoting is a CSV concern, escaping is a spreadsheet
    // concern, and the escaped text is what ends up between the quotes.
    expect(csvCell('=1,2')).toBe('"\'=1,2"');
  });

  it('renders null and undefined as an empty field, never the word "null"', () => {
    expect(csvCell(null)).toBe('');
    expect(csvCell(undefined)).toBe('');
  });

  it('renders dates as ISO 8601 so a spreadsheet reads them as dates', () => {
    expect(csvCell(new Date('2026-12-01T09:30:00.000Z'))).toBe('2026-12-01T09:30:00.000Z');
  });

  it('does not apply the formula guard to a number typed as a number', () => {
    // A negative number is data. Only *text* is a formula risk, and the caller
    // passes numbers as numbers.
    expect(csvCell(-5)).toBe('-5');
    expect(csvCell(0)).toBe('0');
  });
});

describe('csvRow and csvStreamHeader', () => {
  it('joins cells with commas and terminates with CRLF', () => {
    // CRLF rather than LF: RFC 4180 says CRLF, and Excel on Windows is the reader
    // this feature exists for.
    expect(csvRow(['a', 'b', 3])).toBe('a,b,3\r\n');
  });

  it('emits a UTF-8 BOM so Excel reads Arabic as Arabic', () => {
    // Without the BOM, Excel on Windows opens a UTF-8 CSV as the system codepage
    // and "سباكة" becomes mojibake. One byte is the whole fix.
    expect(csvStreamHeader()).toBe('\uFEFF');
  });

  it('declares the row cap the exporter enforces', () => {
    expect(MAX_EXPORT_ROWS).toBe(100_000);
  });
});
