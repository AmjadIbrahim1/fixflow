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

/** `23503` — a foreign key target does not exist (or is in another tenant). */
export function isForeignKeyViolation(error: unknown): boolean {
  return hasPgCode(error, '23503');
}

function hasPgCode(error: unknown, code: string): boolean {
  for (let current = error as { code?: unknown; cause?: unknown } | undefined; current;) {
    if (current.code === code) return true;
    current = current.cause as typeof current;
  }
  return false;
}
