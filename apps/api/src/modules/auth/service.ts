import { createHash, randomBytes } from 'node:crypto';

import { authTokens, users, type Database } from '@fixflow/db';
import { AppError, directionOf, type Locale } from '@fixflow/shared';
import { and, eq, isNull } from 'drizzle-orm';

import { assertPasswordStrength, hashPassword, verifyPassword } from './password.js';
import {
  SESSION_TOUCH_INTERVAL_MS,
  type Session,
  type SessionStore,
} from './session-store.js';

import type { EmailQueue } from '../../lib/email-queue.js';
import type { RateLimiter } from '../../lib/rate-limiter.js';
import type {
  LoginRequest,
  LoginResponse,
  MeResponse,
  RegisterRequest,
  RegisterResponse,
  ResendVerificationRequest,
  VerifyEmailRequest,
  VerifyEmailResponse,
} from '@fixflow/contracts';

/**
 * Registration, email verification, login, logout, and "who am I".
 *
 * Three rules shape this whole file.
 *
 * 1. **Nothing tells an anonymous caller whether an address exists.** `register`
 *    is the one exception, because creating an account with a taken address is
 *    impossible to hide — the person needs to know to sign in instead. `resend`
 *    answers identically whether the address is known, already verified, or
 *    throttled, and `login` answers identically for an unknown address and a
 *    wrong password (in wording *and* in timing), so neither can be used to
 *    enumerate accounts.
 *
 * 2. **A verification link works exactly once.** The token row is marked used in
 *    the same transaction that marks the address verified, so a second click
 *    cannot re-verify, and a replay after the account is deleted cannot resurrect
 *    anything.
 *
 * 3. **Login secrets never leave this module in a cookie or a body.** The service
 *    returns a session id; writing it into the signed cookie is the route's job.
 *    Nothing above this layer ever sees a password hash.
 */

const VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Minimum gap between two verification emails for the same address.
 *
 * Without it, an attacker can make the product send unlimited mail to a victim
 * on demand — the classic "email bombing" pattern — and the mail provider starts
 * treating everything from us as spam. A minute is short enough that a real
 * person who mistyped their address can retry, and long enough that the endpoint
 * is not a free mail relay.
 */
const RESEND_THROTTLE_MS = 60 * 1000;

/** Where a login came from. Both fields are optional so tests can omit them. */
export interface LoginContext {
  /** Client address, used only as part of the rate-limit key. */
  ip?: string;
  userAgent?: string;
}

/**
 * A successful login. Same shape as the HTTP response plus the session id, which
 * only the route sees: the id goes into the cookie and never into the body.
 */
export interface LoginOutcome extends LoginResponse {
  sessionId: string;
}

/** Result of `getMe`: the payload, the (possibly touched) session, and whether
 * the browser's cookie should be re-issued to match. */
export interface MeSession {
  me: MeResponse;
  session: Session;
  renewed: boolean;
}

export interface AuthServiceOptions {
  db: Database;
  emailQueue: EmailQueue;
  /** Session storage: login writes to it, logout and `getMe` read from it. */
  sessions: SessionStore;
  /** Where the verification link points, e.g. `https://app.fixflow.example`. */
  webBaseUrl: string;
  /**
   * Login attempt limiter. Optional so a service constructed for tests that do
   * not exercise throttling does not need a Redis stand-in.
   */
  loginLimiter?: RateLimiter;
  /**
   * Receives failures whose outcome must not change the response — a
   * verification email triggered by an unverified login, for instance. Wired to
   * the logger in production; left undefined in tests that do not care.
   */
  onBackgroundError?: (error: unknown, context: string) => void;
  now?: () => Date;
  verificationTtlMs?: number;
  resendThrottleMs?: number;
}

export class AuthService {
  private readonly db: Database;
  private readonly emailQueue: EmailQueue;
  private readonly sessions: SessionStore;
  private readonly webBaseUrl: string;
  private readonly loginLimiter: RateLimiter | undefined;
  private readonly onBackgroundError: ((error: unknown, context: string) => void) | undefined;
  private readonly now: () => Date;
  private readonly verificationTtlMs: number;
  private readonly resendThrottleMs: number;

  constructor(options: AuthServiceOptions) {
    this.db = options.db;
    this.emailQueue = options.emailQueue;
    this.sessions = options.sessions;
    this.webBaseUrl = options.webBaseUrl.replace(/\/+$/, '');
    this.loginLimiter = options.loginLimiter;
    this.onBackgroundError = options.onBackgroundError;
    this.now = options.now ?? (() => new Date());
    this.verificationTtlMs = options.verificationTtlMs ?? VERIFICATION_TTL_MS;
    this.resendThrottleMs = options.resendThrottleMs ?? RESEND_THROTTLE_MS;
  }

  /**
   * Creates an unverified account and sends a verification link.
   *
   * The account exists and can hold a password immediately, but it grants
   * nothing until the address is verified: an unverified account is a claim, not
   * an identity.
   */
  async register(input: RegisterRequest): Promise<RegisterResponse> {
    const email = normalizeEmail(input.email);

    assertPasswordStrength(input.password, email);

    const passwordHash = await hashPassword(input.password);
    const locale: Locale = input.locale ?? 'ar';

    let user: { id: string; email: string };
    try {
      const [created] = await this.db
        .insert(users)
        .values({
          email,
          passwordHash,
          name: input.name,
          locale,
        })
        .returning({ id: users.id, email: users.email });

      if (!created) throw new Error('register: insert returned no row');
      user = created;
    } catch (error) {
      // Email uniqueness is decided by the database's lower-cased unique index,
      // not by a SELECT beforehand: two simultaneous registrations for the same
      // address would both pass a pre-check and then collide here anyway.
      if (isUniqueViolation(error)) {
        throw new AppError(
          'EMAIL_TAKEN',
          409,
          'هذا البريد الإلكتروني مسجّل بالفعل. جرّب تسجيل الدخول.',
        );
      }
      throw error;
    }

    await this.issueVerification(user, locale);

    return { userId: user.id, requiresEmailVerification: true };
  }

  /**
   * Marks the address verified and spends the token.
   *
   * All three checks (exists, unused, unexpired) happen inside the transaction
   * that updates the row, and the update is conditional on `used_at is null`, so
   * two clicks racing each other cannot both succeed.
   */
  async verifyEmail(input: VerifyEmailRequest): Promise<VerifyEmailResponse> {
    const tokenHash = hashToken(input.token);
    const now = this.now();

    return this.db.transaction(async (tx) => {
      const [token] = await tx
        .select()
        .from(authTokens)
        .where(
          and(eq(authTokens.tokenHash, tokenHash), eq(authTokens.purpose, 'email_verification')),
        )
        .limit(1);

      if (!token) {
        throw new AppError('TOKEN_INVALID', 400, 'رابط التحقق غير صالح.');
      }
      if (token.usedAt !== null) {
        throw new AppError('TOKEN_USED', 410, 'تم استخدام رابط التحقق من قبل.');
      }
      if (token.expiresAt.getTime() <= now.getTime()) {
        throw new AppError('TOKEN_EXPIRED', 410, 'انتهت صلاحية رابط التحقق. اطلب رابطًا جديدًا.');
      }

      const [spent] = await tx
        .update(authTokens)
        .set({ usedAt: now })
        .where(and(eq(authTokens.id, token.id), isNull(authTokens.usedAt)))
        .returning({ id: authTokens.id });

      if (!spent) {
        // Another request spent it between the read and the update above.
        throw new AppError('TOKEN_USED', 410, 'تم استخدام رابط التحقق من قبل.');
      }

      await tx
        .update(users)
        .set({ emailVerifiedAt: now, updatedAt: now })
        .where(eq(users.id, token.userId));

      return { verified: true as const };
    });
  }

  /**
   * Re-issues a verification link, subject to the throttle.
   *
   * Returns the same response for every outcome. The caller learns nothing, and
   * neither does anyone probing the endpoint.
   */
  async resendVerification(input: ResendVerificationRequest): Promise<void> {
    const [user] = await this.db
      .select({
        id: users.id,
        email: users.email,
        locale: users.locale,
        emailVerifiedAt: users.emailVerifiedAt,
      })
      .from(users)
      .where(eq(users.email, normalizeEmail(input.email)))
      .limit(1);

    if (!user || user.emailVerifiedAt !== null) return;

    const [live] = await this.db
      .select({ createdAt: authTokens.createdAt })
      .from(authTokens)
      .where(
        and(
          eq(authTokens.userId, user.id),
          eq(authTokens.purpose, 'email_verification'),
          isNull(authTokens.usedAt),
        ),
      )
      .limit(1);

    if (live && this.now().getTime() - live.createdAt.getTime() < this.resendThrottleMs) {
      return;
    }

    await this.issueVerification(
      { id: user.id, email: user.email },
      user.locale as Locale,
    );
  }

  /**
   * Authenticates an address and opens a session.
   *
   * Order of checks matters:
   *
   * 1. The attempt is counted **before** the password is examined. Counting after
   *    would let an attacker guess indefinitely as long as every guess failed.
   * 2. The password is verified even when no account matches, against a dummy
   *    hash, so "unknown address" and "wrong password" take the same time.
   *    Without that, response time is an account oracle — precisely what `resend`
   *    is careful not to be.
   * 3. An unverified address is rejected with its own code, and the verification
   *    link is re-issued (a fresh token, since only its hash is stored) so the
   *    person is not left with no way forward.
   *
   * The session opens with `activeTenantId: null`: which tenant a user acts in is
   * a separate decision, taken once memberships are resolved.
   */
  async login(input: LoginRequest, context: LoginContext = {}): Promise<LoginOutcome> {
    const email = normalizeEmail(input.email);

    if (this.loginLimiter !== undefined) {
      await this.loginLimiter.consume(rateLimitIdentifier(context.ip, email));
    }

    const [user] = await this.db
      .select({
        id: users.id,
        email: users.email,
        locale: users.locale,
        passwordHash: users.passwordHash,
        emailVerifiedAt: users.emailVerifiedAt,
      })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);

    const passwordHash = user?.passwordHash ?? (await dummyPasswordHash());
    const passwordMatches = await verifyPassword(passwordHash, input.password);

    if (!user || !passwordMatches) {
      // One message, one status, one code for both failures: "no such address"
      // would confirm which addresses are registered.
      throw new AppError(
        'INVALID_CREDENTIALS',
        401,
        'البريد الإلكتروني أو كلمة المرور غير صحيحة.',
      );
    }

    if (user.emailVerifiedAt === null) {
      // A fresh link, not `resendVerification`: that one is time-throttled to stop
      // anonymous mail-bombing, and here the caller has already proved they know
      // the password and spent one of the login limiter's attempts — so the mail
      // is bounded already. Going through the throttle would answer "we sent you a
      // link" while sending nothing.
      //
      // The token is replaced rather than re-sent because only its hash is stored:
      // the link in the inbox cannot be recovered, so the newest mail is the one
      // that works.
      await this.issueVerification(
        { id: user.id, email: user.email },
        user.locale as Locale,
      ).catch((error: unknown) => {
        // Best effort: a mail or database failure must not turn the real reason
        // for the rejection (403) into a 500, and `resend-verification` is still
        // available.
        this.onBackgroundError?.(error, 'auth.login.issueVerification');
      });
      throw new AppError(
        'EMAIL_NOT_VERIFIED',
        403,
        'يجب تأكيد بريدك الإلكتروني قبل تسجيل الدخول. أرسلنا لك رابطًا جديدًا.',
      );
    }

    const session = await this.sessions.create({
      userId: user.id,
      activeTenantId: null,
      ...(context.ip !== undefined ? { ip: context.ip } : {}),
      ...(context.userAgent !== undefined ? { userAgent: context.userAgent } : {}),
    });

    return {
      userId: user.id,
      activeTenantId: session.activeTenantId,
      sessionId: session.id,
    };
  }

  /**
   * Ends one session.
   *
   * Idempotent by design: `null` (no cookie, or one that failed verification) and
   * an unknown id both return normally. Logging out twice, or from a tab whose
   * cookie is already stale, must not produce an error the UI has to explain.
   */
  async logout(sessionId: string | null): Promise<void> {
    if (sessionId === null) return;
    await this.sessions.destroy(sessionId);
  }

  /**
   * Resolves the signed-in user for a session id.
   *
   * A session that points at a user who no longer exists is destroyed rather than
   * reported as valid: a deleted account must not keep a working cookie.
   *
   * Activity is recorded here — on a throttle, not on every request — so an
   * actively used session slides forward instead of expiring seven days after
   * login. `renewed` tells the route whether the browser's cookie must be
   * re-issued: extending the server's TTL while leaving the cookie to expire
   * would log the person out on schedule anyway.
   */
  async getMe(sessionId: string | null): Promise<MeSession> {
    if (sessionId === null) {
      throw new AppError('SESSION_EXPIRED', 401, 'سجّل الدخول للمتابعة.');
    }

    const session = await this.sessions.read(sessionId);
    if (session === null) {
      throw new AppError('SESSION_EXPIRED', 401, 'انتهت الجلسة. سجّل الدخول من جديد.');
    }

    const [user] = await this.db
      .select({
        id: users.id,
        email: users.email,
        name: users.name,
        locale: users.locale,
        emailVerifiedAt: users.emailVerifiedAt,
      })
      .from(users)
      .where(eq(users.id, session.userId))
      .limit(1);

    if (!user) {
      await this.sessions.destroy(session.id);
      throw new AppError('SESSION_EXPIRED', 401, 'انتهت الجلسة. سجّل الدخول من جديد.');
    }

    // `Date.parse` on the stored ISO string rather than a stored epoch: the
    // session payload stays readable in Redis, which is worth more than the
    // microseconds it costs.
    const renewed =
      this.now().getTime() - Date.parse(session.lastSeenAt) >= SESSION_TOUCH_INTERVAL_MS;
    const active = renewed ? await this.sessions.touch(session) : session;

    return {
      me: {
        id: user.id,
        email: user.email,
        name: user.name,
        locale: user.locale as Locale,
        emailVerifiedAt: user.emailVerifiedAt?.toISOString() ?? null,
        activeTenantId: active.activeTenantId,
      },
      session: active,
      renewed,
    };
  }

  /**
   * Replaces any live verification token for the user and queues the email.
   *
   * The delete-then-insert is forced by the partial unique index on
   * `(user_id, purpose) where used_at is null`: only one link per purpose may be
   * live, so resending invalidates the previous one instead of leaving two
   * working links in two inboxes.
   */
  private async issueVerification(
    user: { id: string; email: string },
    locale: Locale,
  ): Promise<void> {
    const rawToken = createToken();
    const now = this.now();

    await this.db.transaction(async (tx) => {
      await tx
        .delete(authTokens)
        .where(
          and(
            eq(authTokens.userId, user.id),
            eq(authTokens.purpose, 'email_verification'),
            isNull(authTokens.usedAt),
          ),
        );

      await tx.insert(authTokens).values({
        userId: user.id,
        purpose: 'email_verification',
        tokenHash: hashToken(rawToken),
        expiresAt: new Date(now.getTime() + this.verificationTtlMs),
        createdAt: now,
      });
    });

    await this.emailQueue.enqueue({
      to: user.email,
      template: 'verify-email',
      locale,
      data: {
        verifyUrl: `${this.webBaseUrl}/verify-email?token=${rawToken}`,
        direction: directionOf(locale),
      },
    });
  }
}

function createToken(): string {
  return randomBytes(32).toString('base64url');
}

/**
 * Normalises an address the way `users.email` stores it.
 *
 * The HTTP boundary already does this through the contract schema, but the
 * service is also called from jobs and tests, and an address that differs only
 * in case must never become a second account. Doing it here as well makes the
 * guarantee a property of the service rather than of one caller.
 */
function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Only the hash is stored, so a leaked database cannot be used to verify
 * addresses. SHA-256 is sufficient here (unlike for passwords) because the input
 * is already 256 bits of entropy — there is nothing to brute-force.
 */
export function hashToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex');
}

function isUniqueViolation(error: unknown): boolean {
  for (let current = error as { code?: unknown; cause?: unknown } | undefined; current; ) {
    if (current.code === '23505') return true;
    current = current.cause as typeof current;
  }
  return false;
}

/**
 * Rate-limit key: client address **and** address, not either alone.
 *
 * Keying on the IP alone lets one shared office network lock out an innocent
 * colleague; keying on the email alone lets an attacker with many addresses
 * spread guesses across them. Using the pair charges for both, and keeps one
 * person's failures from exhausting another's allowance.
 */
function rateLimitIdentifier(ip: string | undefined, email: string): string {
  return `${ip ?? 'unknown-ip'}|${email}`;
}

/**
 * A verification target for addresses that do not exist.
 *
 * Argon2 cost is set by the hash parameters, not by the password, so verifying
 * against this takes as long as verifying a real hash — which is the entire
 * point: it makes "no such account" and "wrong password" indistinguishable by
 * timing.
 *
 * Built once per process and only on first use: hashing during module load would
 * add ~50 ms to every import, including scripts that never log anyone in.
 */
let dummyHashPromise: Promise<string> | undefined;

function dummyPasswordHash(): Promise<string> {
  dummyHashPromise ??= hashPassword(`fixflow-dummy-${randomBytes(16).toString('hex')}`);
  return dummyHashPromise;
}
