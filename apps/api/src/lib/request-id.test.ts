import { describe, expect, it } from 'vitest';

import { isValidRequestId, REQUEST_ID_HEADER, resolveRequestId } from './request-id.js';

describe('resolveRequestId', () => {
  it('keeps a well-formed id supplied by the caller', () => {
    expect(resolveRequestId('abc-123_XYZ')).toBe('abc-123_XYZ');
  });

  it('generates a fresh UUID when the header is absent', () => {
    const id = resolveRequestId(undefined);

    expect(id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('generates a fresh UUID when the supplied value is malformed', () => {
    const id = resolveRequestId('contains spaces and /slashes');

    expect(id).not.toBe('contains spaces and /slashes');
    expect(isValidRequestId(id)).toBe(true);
  });

  it('generates a fresh UUID when an array of headers is supplied', () => {
    const id = resolveRequestId(['a', 'b']);

    expect(isValidRequestId(id)).toBe(true);
  });

  it('accepts UUIDv7-shaped ids', () => {
    expect(isValidRequestId('0190f2c0-1111-7000-8000-000000000000')).toBe(true);
  });

  it('rejects values longer than 128 characters', () => {
    expect(isValidRequestId('a'.repeat(129))).toBe(false);
  });

  it('exposes the header name used on the wire', () => {
    expect(REQUEST_ID_HEADER).toBe('x-request-id');
  });
});
