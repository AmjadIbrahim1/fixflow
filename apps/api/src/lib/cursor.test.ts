import { describe, expect, it } from 'vitest';

import { decodeCursor, encodeCursor } from './cursor.js';

/**
 * Cursor encoding (P4-T2).
 *
 * The roundtrip is the boring half. The half worth testing is what happens to a
 * cursor that a client edited, truncated, or invented: it has to come back as a
 * `400 VALIDATION_ERROR` naming `cursor`, not as a PostgreSQL cast error inside a
 * query — which is what a raw `where id > $1::uuid` would produce.
 */
describe('cursor', () => {
  const payload = {
    t: '2026-11-28T07:00:00.000Z',
    i: '0192f0a0-0000-7000-8000-000000000000',
  };

  it('round-trips a payload unchanged', () => {
    expect(decodeCursor(encodeCursor(payload))).toEqual(payload);
  });

  it('produces an opaque value, not JSON', () => {
    // A client that can read the sort key can construct its own cursor, and then
    // "next page" becomes "row I want to see".
    expect(encodeCursor(payload)).not.toContain('{');
    expect(encodeCursor(payload)).not.toContain('2026');
  });

  it.each([
    ['plain text that is not base64 of JSON', 'not-a-cursor'],
    ['base64url of something that is not JSON', Buffer.from('hello').toString('base64url')],
    [
      'JSON with the wrong shape',
      Buffer.from(JSON.stringify({ t: 'yesterday', i: 'x' })).toString('base64url'),
    ],
    [
      'a timestamp that is not ISO-8601',
      Buffer.from(JSON.stringify({ t: '28/11/2026', i: payload.i })).toString('base64url'),
    ],
    [
      'an id that is not a UUID',
      Buffer.from(JSON.stringify({ t: payload.t, i: '42' })).toString('base64url'),
    ],
  ])('rejects %s with VALIDATION_ERROR', (_label, raw) => {
    expect(() => decodeCursor(raw)).toThrowError(
      expect.objectContaining({
        code: 'VALIDATION_ERROR',
        status: 400,
      }),
    );
  });
});
