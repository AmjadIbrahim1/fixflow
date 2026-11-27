import { isApiError } from '@/lib/api';

/**
 * Turns an API failure into a translation key.
 *
 * The server's messages are Arabic-only (they are written for logs and for the
 * last line of defence); the UI has to speak the user's chosen language. Mapping
 * on `code` — the stable contract — means the copy lives in the catalogue, and a
 * server rewording cannot break the interface.
 *
 * Unknown codes fall back to a generic message rather than showing raw prose:
 * an untranslated server string in the middle of an English page is worse than
 * "something went wrong, try again".
 */
const CODE_KEYS: Record<string, string> = {
  INVALID_CREDENTIALS: 'auth.errors.invalidCredentials',
  EMAIL_NOT_VERIFIED: 'auth.errors.emailNotVerified',
  EMAIL_TAKEN: 'auth.errors.emailTaken',
  WEAK_PASSWORD: 'auth.errors.weakPassword',
  TOKEN_INVALID: 'auth.errors.tokenInvalid',
  TOKEN_EXPIRED: 'auth.errors.tokenExpired',
  TOKEN_USED: 'auth.errors.tokenUsed',
  SESSION_EXPIRED: 'auth.errors.sessionExpired',
  MEMBERSHIP_PENDING: 'auth.errors.membershipPending',
  MEMBERSHIP_REJECTED: 'auth.errors.membershipRejected',
  SINGLE_MEMBERSHIP: 'auth.errors.singleMembership',
  LAST_ADMIN: 'auth.errors.lastAdmin',
  FORBIDDEN: 'auth.errors.forbidden',
  RATE_LIMITED: 'auth.errors.rateLimited',
  NETWORK_ERROR: 'auth.errors.network',
  VALIDATION_ERROR: 'auth.errors.validation',
};

export function errorMessageKey(error: unknown): string {
  if (isApiError(error)) {
    return CODE_KEYS[error.code] ?? 'auth.errors.generic';
  }
  return 'auth.errors.generic';
}
