import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * The gate's own inputs (P13-T18, F3 of the final audit). This does not
 * re-implement `scripts/security/audit-gate.mjs`; it keeps the exception list
 * from silently turning into a permanent allowlist: every entry must carry a
 * reason, an upgrade, and a review date in the future.
 */
const ROOT = resolve(__dirname, '..', '..', '..');

describe('dependency audit exceptions', () => {
  const entries = (
    JSON.parse(
      readFileSync(resolve(ROOT, 'scripts', 'security', 'audit-exceptions.json'), 'utf8'),
    ) as {
      advisories: Array<Record<string, string>>;
    }
  ).advisories;

  it('documents every accepted advisory fully', () => {
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      expect(entry['id'], 'id').toMatch(/^\d+$/);
      expect(entry['module'], 'module').toBeTruthy();
      expect(['high', 'critical']).toContain(entry['severity']);
      expect(entry['reason']?.length ?? 0, 'reason').toBeGreaterThan(40);
      expect(entry['upgrade']?.length ?? 0, 'upgrade').toBeGreaterThan(10);
      expect(entry['reviewBy'], 'reviewBy').toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it('has not expired', () => {
    for (const entry of entries) {
      expect(Date.parse(`${entry['reviewBy']}T23:59:59Z`), entry['module']).toBeGreaterThan(
        Date.now(),
      );
    }
  });

  it('never lists the same advisory twice', () => {
    const ids = entries.map((entry) => entry['id']);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
