/**
 * PostgreSQL error inspection.
 *
 * Drizzle wraps driver errors, so the code lives somewhere in a `cause` chain
 * rather than on the error handed to the caller. Both the registration path and
 * the organization-creation path need to translate a unique violation into a
 * product error, so the walk lives here instead of being copied twice.
 */
export function isUniqueViolation(error: unknown): boolean {
  return hasPgCode(error, '23505');
}

/**
 * `40001` (serialization failure) or `40P01` (deadlock detected).
 *
 * PostgreSQL aborts one of two transactions that cannot be ordered; the write
 * did not happen and the caller can safely try again. Reporting these as a 500
 * invites a retry loop against a server that is behaving exactly as documented,
 * so they map to `409 CONFLICT` with `Retry-After` instead (edgeCases Q102).
 */
export function isRetryableTransactionError(error: unknown): boolean {
  return hasPgCode(error, '40001') || hasPgCode(error, '40P01');
}

function hasPgCode(error: unknown, code: string): boolean {
  for (let current = error as { code?: unknown; cause?: unknown } | undefined; current;) {
    if (current.code === code) return true;
    current = current.cause as typeof current;
  }
  return false;
}
