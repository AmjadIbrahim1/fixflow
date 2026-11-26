import { describe, expect, it } from 'vitest';

import { TenantContextMissingError } from './tenant.js';

/**
 * Unit tests for the guard rails around tenant context.
 *
 * The behaviour that actually needs a database — that RLS returns zero rows
 * without context and never leaks across pooled connections — lives in
 * `tenant.integration.test.ts`. These tests pin the cheap invariants that must
 * hold before any query is attempted.
 */
describe('TenantContextMissingError', () => {
  it('is an Error carrying the shared error code', () => {
    const error = new TenantContextMissingError('no tenant');

    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe('TENANT_CONTEXT_MISSING');
    expect(error.status).toBe(500);
  });
});
