import { AppError } from '@fixflow/shared';
import { hash, verify } from '@node-rs/argon2';


/**
 * Password hashing and strength policy.
 *
 * Argon2id at OWASP's recommended baseline: 19 MiB of memory, 2 iterations, no
 * parallelism. The parameters are written out rather than left to the library's
 * defaults, because a dependency bump that lowered a default would silently
 * weaken every hash written afterwards, with nothing in the code to notice.
 *
 * 19 MiB is chosen deliberately: it is enough to make GPU and ASIC cracking
 * expensive, while still letting a small API instance verify a login on a shared
 * core without a latency spike. Raising it is a config change plus a rehash on
 * next login, not a migration.
 */
const ARGON2_OPTIONS = {
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

export const MIN_PASSWORD_LENGTH = 10;
export const MAX_PASSWORD_LENGTH = 128;

/**
 * Passwords that appear at the top of every breach corpus. The list is short on
 * purpose: it catches the choices a person actually makes when a form demands
 * ten characters ("password123", "qwerty1234"), and no denylist is a substitute
 * for length. A full corpus belongs in a service, not a source file.
 */
const COMMON_PASSWORDS = new Set([
  '1234567890',
  '12345678910',
  'password12',
  'password123',
  'password1234',
  'passw0rd123',
  'qwerty1234',
  'qwertyuiop',
  'iloveyou12',
  'admin12345',
  'welcome123',
  'letmein123',
  'changeme12',
  'abcd123456',
  'aaaaaaaaaa',
  'mmm12345678',
]);

export async function hashPassword(plain: string): Promise<string> {
  return hash(plain, ARGON2_OPTIONS);
}

/**
 * Verifies a password against a stored hash.
 *
 * A malformed or truncated hash returns `false` instead of throwing: the only
 * way to reach that state is a corrupt row, and the correct response is a
 * failed login, not a 500 that tells an attacker this account is special.
 */
export async function verifyPassword(storedHash: string, plain: string): Promise<boolean> {
  try {
    return await verify(storedHash, plain);
  } catch {
    return false;
  }
}

/**
 * Rejects passwords that are long enough but still trivially guessable.
 *
 * Every rejection names the rule it broke. The point is that a person can act on
 * the message without guessing which of six requirements they missed, and that
 * the API never says "invalid password" for something as specific as "your
 * password contains your email address".
 *
 * `email` is optional so the same policy can run where no address is known, but
 * callers that have one should always pass it.
 */
export function assertPasswordStrength(password: string, email?: string): void {
  const length = [...password].length;

  if (length < MIN_PASSWORD_LENGTH) {
    throw weakPassword(`يجب أن تكون كلمة المرور ${MIN_PASSWORD_LENGTH} أحرف على الأقل.`);
  }
  if (length > MAX_PASSWORD_LENGTH) {
    throw weakPassword(`يجب ألا تتجاوز كلمة المرور ${MAX_PASSWORD_LENGTH} حرفًا.`);
  }

  const normalized = password.toLowerCase();

  if (COMMON_PASSWORDS.has(normalized)) {
    throw weakPassword('كلمة المرور شائعة جدًا، اختر كلمة أخرى.');
  }

  // "aaaaaaaaaa" and "1111111111" pass any length rule and are in every
  // wordlist; a single repeated character can never be a real choice.
  if (new Set(normalized).size === 1) {
    throw weakPassword('لا يمكن أن تتكوّن كلمة المرور من حرف واحد مكرر.');
  }

  if (isSequential(normalized)) {
    throw weakPassword('لا يمكن أن تكون كلمة المرور سلسلة متتابعة مثل 1234567890.');
  }

  if (email !== undefined && email !== '') {
    const localPart = email.split('@')[0]?.toLowerCase() ?? '';
    // Only worth checking when the local part is distinctive; "ab" would flag
    // almost any password and teach people to route around the check.
    if (localPart.length >= 3 && normalized.includes(localPart)) {
      throw weakPassword('لا يمكن أن تحتوي كلمة المرور على بريدك الإلكتروني.');
    }
  }
}

function weakPassword(message: string): AppError {
  return new AppError('WEAK_PASSWORD', 422, message);
}

/** Ten or more ascending/descending single steps, e.g. `0123456789`. */
function isSequential(password: string): boolean {
  if (password.length < 6) return false;

  let ascending = true;
  let descending = true;
  for (let index = 1; index < password.length; index += 1) {
    const delta = password.charCodeAt(index) - password.charCodeAt(index - 1);
    if (delta !== 1) ascending = false;
    if (delta !== -1) descending = false;
    if (!ascending && !descending) return false;
  }

  return true;
}
