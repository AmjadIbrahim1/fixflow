import { isApiError } from './api';

/**
 * Turns an API failure into a translation key.
 *
 * The server's messages are Arabic-only (they are written for logs and for the last
 * line of defence); the UI has to speak the user's chosen language. Mapping on
 * `code` — the stable contract — means the copy lives in the catalogue, and a
 * server rewording cannot break the interface.
 *
 * Unknown codes fall back to a generic message rather than showing raw prose: an
 * untranslated server string in the middle of an English page is worse than
 * "something went wrong, try again".
 *
 * This lives in `lib` rather than in `features/auth` because it is not an
 * authentication concern: requests, work orders and SLA screens fail with the same
 * codes, and while it sat under `auth/` every other feature either imported across
 * a feature boundary or printed `error.message`.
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
  ORGANIZATION_DELETED: 'auth.errors.organizationDeleted',
  FORBIDDEN: 'auth.errors.forbidden',
  RATE_LIMITED: 'auth.errors.rateLimited',
  /**
   * The CSRF origin guard's refusal (2026-12-06).
   *
   * It used to fall through to `errors.generic`, which is how "open the app at
   * the LAN address instead of 127.0.0.1" presented itself as "something went
   * wrong, try again" — an unfixable message for a fixable cause.
   */
  CSRF_ORIGIN_REJECTED: 'auth.errors.originRejected',
  NETWORK_ERROR: 'auth.errors.network',
  VALIDATION_ERROR: 'auth.errors.validation',

  // Domain failures a person can act on.
  NOT_FOUND: 'errors.notFound',
  CONFLICT: 'errors.conflict',
  STALE_VERSION: 'errors.staleVersion',
  ILLEGAL_TRANSITION: 'errors.illegalTransition',
  FILE_TOO_LARGE: 'errors.fileTooLarge',
  INVALID_FILE_TYPE: 'errors.invalidFileType',
  REOPEN_WINDOW_EXPIRED: 'errors.reopenWindowExpired',
  DEPTH_EXCEEDED: 'errors.depthExceeded',
  TECH_UNAVAILABLE: 'errors.technicianUnavailable',
  EXPORT_TOO_LARGE: 'errors.exportTooLarge',
  PAYMENT_EXCEEDS_BALANCE: 'errors.paymentExceedsBalance',
  INVOICE_ALREADY_ISSUED: 'errors.invoiceAlreadyIssued',
  INVOICE_PDF_MISSING: 'errors.invoicePdfMissing',

  // P10-T1: the role editor's own answers, each of which names the fix.
  PERMISSION_NOT_HELD: 'roles.errors.permissionNotHeld',
  SYSTEM_ROLE: 'roles.errors.systemRole',
  ROLE_NAME_TAKEN: 'roles.errors.nameTaken',

  // P10-T3: the settings screen. A taken handle is the one failure an operator
  // can fix in place, so it gets its own sentence instead of a generic conflict.
  SLUG_TAKEN: 'settings.errors.slugTaken',
};

export function errorMessageKey(error: unknown): string {
  if (isApiError(error)) {
    return CODE_KEYS[error.code] ?? 'errors.generic';
  }
  return 'errors.generic';
}
