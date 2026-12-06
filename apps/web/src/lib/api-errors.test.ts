import { describe, expect, it } from 'vitest';

import { ApiError } from './api';
import { errorMessageKey } from './api-errors';

/**
 * The code → copy map (2026-12-06).
 *
 * The defect this file exists because of: the CSRF origin guard answered
 * `403 CSRF_ORIGIN_REJECTED`, the map had no entry for it, and the sign-in screen
 * showed "something went wrong, try again" — an unfixable message for a fixable
 * cause (the app was opened at a LAN address the server did not allow).
 */
function apiError(code: string): ApiError {
  return new ApiError(code, 403, 'خادم');
}

describe('errorMessageKey', () => {
  it('names the setting to fix when the origin was refused', () => {
    expect(errorMessageKey(apiError('CSRF_ORIGIN_REJECTED'))).toBe('auth.errors.originRejected');
  });

  it('keeps the codes a person can act on mapped', () => {
    expect(errorMessageKey(apiError('EMAIL_NOT_VERIFIED'))).toBe('auth.errors.emailNotVerified');
    expect(errorMessageKey(apiError('RATE_LIMITED'))).toBe('auth.errors.rateLimited');
  });

  it('falls back to the generic sentence for a code with no copy', () => {
    expect(errorMessageKey(apiError('SOMETHING_NEW'))).toBe('errors.generic');
  });

  it('falls back for anything that is not an API error', () => {
    expect(errorMessageKey(new Error('boom'))).toBe('errors.generic');
  });
});
