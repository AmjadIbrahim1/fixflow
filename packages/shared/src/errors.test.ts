import { describe, expect, it } from 'vitest';

import { AppError, ERROR_CODES, isAppError } from './errors.js';

describe('AppError', () => {
  it('carries a machine-readable code, an http status, and a message', () => {
    const error = new AppError('FORBIDDEN', 403, 'You cannot do that');

    expect(error.code).toBe('FORBIDDEN');
    expect(error.status).toBe(403);
    expect(error.message).toBe('You cannot do that');
    expect(error.name).toBe('AppError');
  });

  it('keeps optional details off the instance when not provided', () => {
    const error = new AppError('NOT_FOUND', 404, 'Missing');

    expect(error.details).toBeUndefined();
  });

  it('stores validation details when provided', () => {
    const details = [{ path: 'email', message: 'Invalid email' }];
    const error = new AppError('VALIDATION_ERROR', 400, 'Invalid input', details);

    expect(error.details).toEqual(details);
  });

  it('is an Error subclass so stacks and instanceof work', () => {
    const error = new AppError('INTERNAL_ERROR', 500, 'Boom');

    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(AppError);
    expect(error.stack).toBeDefined();
  });
});

describe('isAppError', () => {
  it('recognises AppError values', () => {
    expect(isAppError(new AppError('FORBIDDEN', 403, 'nope'))).toBe(true);
  });

  it('rejects plain errors, strings, and nullish values', () => {
    expect(isAppError(new Error('boom'))).toBe(false);
    expect(isAppError('FORBIDDEN')).toBe(false);
    expect(isAppError(null)).toBe(false);
    expect(isAppError(undefined)).toBe(false);
  });
});

describe('ERROR_CODES', () => {
  it('maps every code to a default http status', () => {
    for (const [code, status] of Object.entries(ERROR_CODES)) {
      expect(typeof code).toBe('string');
      expect(status).toSatisfy((value: number) => value >= 400 && value < 600);
    }
  });

  it('includes the tenancy and auth codes the plan depends on', () => {
    expect(ERROR_CODES).toHaveProperty('TENANT_IN_BODY', 400);
    expect(ERROR_CODES).toHaveProperty('TENANT_CONTEXT_MISSING', 500);
    expect(ERROR_CODES).toHaveProperty('INVALID_CREDENTIALS', 401);
    expect(ERROR_CODES).toHaveProperty('EMAIL_NOT_VERIFIED', 403);
    expect(ERROR_CODES).toHaveProperty('MEMBERSHIP_PENDING', 403);
    expect(ERROR_CODES).toHaveProperty('ILLEGAL_TRANSITION', 409);
    expect(ERROR_CODES).toHaveProperty('STALE_VERSION', 409);
    expect(ERROR_CODES).toHaveProperty('LAST_ADMIN', 409);
    expect(ERROR_CODES).toHaveProperty('CAPACITY_EXCEEDED', 409);
    expect(ERROR_CODES).toHaveProperty('SESSION_STORE_UNAVAILABLE', 503);
  });

  it('defaults AppError status from the code when derived', () => {
    const error = AppError.fromCode('NOT_FOUND', 'No such request');

    expect(error.status).toBe(404);
    expect(error.code).toBe('NOT_FOUND');
  });
});
