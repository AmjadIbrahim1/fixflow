import { describe, expect, it } from 'vitest';

import { uuidv7 } from './ids.js';

describe('uuidv7', () => {
  it('returns a canonical 36-character UUID string', () => {
    const id = uuidv7();

    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(id).toHaveLength(36);
  });

  it('generates lexicographically ordered ids within the same millisecond', () => {
    const generated = Array.from({ length: 50 }, () => uuidv7());
    const sorted = [...generated].sort();

    expect(sorted).toEqual(generated);
  });

  it('generates unique ids', () => {
    const generated = new Set(Array.from({ length: 500 }, () => uuidv7()));

    expect(generated.size).toBe(500);
  });
});
