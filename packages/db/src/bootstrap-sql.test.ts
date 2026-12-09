import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * The bootstrap SQL the migration runner applies before drizzle (P13 portability).
 *
 * These are statement-level assertions, not privilege tests: the privileges are
 * proved against a real PostgreSQL in `database-roles.integration.test.ts`. What is
 * pinned here is the shape of `001_uuidv7.sql`, because both failures it now guards
 * are invisible on PostgreSQL 17 — the version every development stack runs — and
 * only appear on the hosted project (PostgreSQL 18), which is the worst place to
 * discover them.
 */

const sqlDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'sql');

function readSql(name: string): string {
  return readFileSync(join(sqlDir, name), 'utf8');
}

describe('001_uuidv7.sql', () => {
  const sql = readSql('001_uuidv7.sql');

  it('does not replace the built-in uuidv7 of PostgreSQL 18', () => {
    // `CREATE OR REPLACE FUNCTION` requires owning the function it replaces, and the
    // built-in belongs to the system, so an unconditional statement fails the very
    // first migration on a PostgreSQL 18 project with
    // `must be owner of function uuidv7`. The creation therefore lives inside a
    // guard that looks for the built-in first.
    expect(sql).toContain("n.nspname = 'pg_catalog'");
    expect(sql).toContain('IF NOT EXISTS');
    expect(sql).toMatch(/DO \$\$/);

    // No top-level CREATE: the only `CREATE OR REPLACE FUNCTION` in the file sits
    // inside the dynamic statement, between its `EXECUTE $fn$` and closing `$fn$;`.
    const dynamicStart = sql.indexOf('EXECUTE $fn$');
    const dynamicEnd = sql.indexOf('$fn$;', dynamicStart + 1);
    // The needle is the exact statement, not the phrase: the note above it explains
    // why a built-in cannot be replaced and names it too.
    const statement = 'CREATE OR REPLACE FUNCTION public.uuidv7()';
    const createAt = sql.indexOf(statement);

    expect(dynamicStart).toBeGreaterThanOrEqual(0);
    expect(dynamicEnd).toBeGreaterThan(dynamicStart);
    expect(createAt).toBeGreaterThan(dynamicStart);
    expect(createAt).toBeLessThan(dynamicEnd);
    expect(sql.split(statement)).toHaveLength(2);

    // And the guard is what surrounds it: the built-in check comes first.
    expect(sql.indexOf("n.nspname = 'pg_catalog'")).toBeLessThan(createAt);
  });

  it('still defines the backport for PostgreSQL 17 and earlier', () => {
    // The guard must skip, not silently drop the function: on 17 there is no
    // built-in, and every table default calls `uuidv7()`.
    const guarded = /EXECUTE \$fn\$([\s\S]*?)\$fn\$;/.exec(sql)?.[1] ?? '';

    expect(guarded).toContain('CREATE OR REPLACE FUNCTION public.uuidv7()');
    expect(guarded).toContain('LANGUAGE plpgsql');
    expect(guarded).toContain('RETURN encode(uuid_bytes,');
  });

  it('keeps the nested dollar-quote tags distinct', () => {
    // The function body is delimited inside the dynamic statement; identical tags
    // would close the outer literal early and the file would not parse at all.
    expect(sql).toContain('$fn$');
    expect(sql).toContain('$body$');
    expect(sql.indexOf('$fn$')).toBeLessThan(sql.indexOf('$body$'));
  });
});
