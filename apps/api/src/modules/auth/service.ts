import { createHash, randomBytes } from 'node:crypto';

import { authTokens, organizationMembers, users, withUser, type Database } from '@fixflow/db';
import { AppError, DEFAULT_LOCALE, type Locale } from '@fixflow/shared';
import { and, desc, eq, isNull, or, sql } from 'drizzle-orm';

import { RateLimitExceededError, type RateLimiter } from '../../lib/rate-limiter.js';
import { requireSession as requireLiveSession } from '../../lib/require-session.js';
import { noopRealtimeEmitter, type RealtimeEmitter } from '../../realtime/emitter.js';

import { assertPasswordStrength, hashPassword, verifyPassword } from './password.js';
import { SESSION_TOUCH_INTERVAL_MS, type Session, type SessionStore } from './session-store.js';

import type { EmailQueue } from '../../lib/email-queue.js';
import type {
  ChangeEmailConfirmRequest,
  ChangeEmailConfirmResponse,
  ChangeEmailRequest,
  ForgotPasswordRequest,
  LoginRequest,
  LoginResponse,
  MeResponse,
  RegisterRequest,
  RegisterResponse,
  ResendVerificationRequest,
  ResetPasswordRequest,
  ResetPasswordResponse,
  SwitchTenantRequest,
  SwitchTenantResponse,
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
 * Lifetime of a reset link.
 *
 * Fifteen minutes is the trade between "long enough to reach the inbox on a
 * phone" and "short enough that a leaked mailbox archive is not a standing key to
 * the account". Any longer and the link starts outliving the incident that
 * prompted it.
 */
const RESET_TTL_MS = 15 * 60 * 1000;

/**
 * Lifetime of an email-change confirmation.
 *
 * A day, not fifteen minutes: this is not an emergency action, and the person has
 * to open *two* inboxes. The window is bounded by the two confirmations, not by
 * urgency.
 */
const EMAIL_CHANGE_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Minimum gap between two reset emails for the same address.
 *
 * The same reasoning as `RESEND_THROTTLE_MS`: without it, the endpoint is a free
 * way to flood someone's inbox. Unlike verification, the person asking is
 * anonymous, so the answer stays uniform and only the mail is suppressed.
 */
const RESET_THROTTLE_MS = 60 * 1000;

/**
 * Minimum gap between two change requests for the same account.
 *
 * Each request sends two emails, so the cost of a repeat is twice the annoyance.
 * The caller is authenticated here, so an honest 429 is better than a silent
 * no-op — but only after the first request has actually been sent.
 */
const EMAIL_CHANGE_THROTTLE_MS = 60 * 1000;

/** The three kinds of single-use link this module mints. */
type AuthTokenPurpose = 'email_verification' | 'password_reset' | 'email_change';

/**
 * What an email-change token carries besides its hash.
 *
 * One row holds the whole change: the address being added, the hash of the
 * *other* side's token, and when each side agreed. It is one row because the
 * change is one decision — two independent tokens could otherwise be confirmed
 * weeks apart for two different addresses.
 */
interface EmailChangePayload {
  newEmail: string;
  /** SHA-256 of the token mailed to the *current* address. */
  oldTokenHash: string;
  oldConfirmedAt: string | null;
  newConfirmedAt: string | null;
}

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

/** Where a reset request came from: the limiter keys on the client address. */
export interface PasswordResetContext {
  ip?: string;
}

/**
 * Where a registration came from. Only the client address is used, and only as
 * the rate-limit key — never stored on the user row.
 */
export interface RegisterContext {
  ip?: string;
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
  /**
   * Closes live sockets when sessions are revoked. Optional so the many tests that
   * never open a socket need no emitter; production wires the real one.
   */
  realtime?: RealtimeEmitter;
  /** Where the verification link points, e.g. `https://app.fixflow.example`. */
  webBaseUrl: string;
  /**
   * Login attempt limiter. Optional so a service constructed for tests that do
   * not exercise throttling does not need a Redis stand-in.
   */
  loginLimiter?: RateLimiter;
  /**
   * "Forgot password" limiter. Optional for the same reason as `loginLimiter`,
   * and keyed the same way (client address + address) so one office cannot be
   * locked out by a colleague's guesses.
   */
  resetLimiter?: RateLimiter;
  /**
   * Registration limiter, keyed on the client address alone.
   *
   * `register` is the one unauthenticated endpoint that writes a user row, spends
   * an Argon2id hash (tens of milliseconds of CPU each) and enqueues a
   * verification email, so an unthrottled caller gets both a CPU sink and a mail
   * relay. The key cannot include the address: every request carries a fresh one,
   * which is exactly what an abuser would send. Optional for the same reason as
   * the other two — a test that never registers needs no Redis stand-in.
   */
  registerLimiter?: RateLimiter;
  /**
   * Receives failures whose outcome must not change the response — a
   * verification email triggered by an unverified login, for instance. Wired to
   * the logger in production; left undefined in tests that do not care.
   */
  onBackgroundError?: (error: unknown, context: string) => void;
  now?: () => Date;
  verificationTtlMs?: number;
  resendThrottleMs?: number;
  resetTtlMs?: number;
  resetThrottleMs?: number;
  emailChangeTtlMs?: number;
  emailChangeThrottleMs?: number;
  /**
   * The deployment is a demo, so registration does not wait for an inbox
   * (P13-T12).
   *
   * A demo has no working outbound path for most addresses — a shared Resend
   * account may only deliver to its own owner until a domain is verified — so
   * "confirm your email" would be a dead end for every visitor but the key's
   * owner. In this mode the account is created **already verified** and no
   * message is queued; the register screen says so. Everything else about an
   * account is unchanged: it still has a password, it still gets a session only
   * through `login`, and it still needs a membership to see anything.
   */
  demoMode?: boolean;
}

export class AuthService {
  private readonly db: Database;
  private readonly emailQueue: EmailQueue;
  private readonly sessions: SessionStore;
  private readonly realtime: RealtimeEmitter;
  private readonly webBaseUrl: string;
  private readonly loginLimiter: RateLimiter | undefined;
  private readonly resetLimiter: RateLimiter | undefined;
  private readonly registerLimiter: RateLimiter | undefined;
  private readonly onBackgroundError: ((error: unknown, context: string) => void) | undefined;
  private readonly now: () => Date;
  private readonly verificationTtlMs: number;
  private readonly resendThrottleMs: number;
  private readonly resetTtlMs: number;
  private readonly resetThrottleMs: number;
  private readonly emailChangeTtlMs: number;
  private readonly emailChangeThrottleMs: number;
  private readonly demoMode: boolean;

  constructor(options: AuthServiceOptions) {
    this.db = options.db;
    this.emailQueue = options.emailQueue;
    this.sessions = options.sessions;
    this.realtime = options.realtime ?? noopRealtimeEmitter;
    this.webBaseUrl = options.webBaseUrl.replace(/\/+$/, '');
    this.loginLimiter = options.loginLimiter;
    this.resetLimiter = options.resetLimiter;
    this.registerLimiter = options.registerLimiter;
    this.onBackgroundError = options.onBackgroundError;
    this.now = options.now ?? (() => new Date());
    this.verificationTtlMs = options.verificationTtlMs ?? VERIFICATION_TTL_MS;
    this.resendThrottleMs = options.resendThrottleMs ?? RESEND_THROTTLE_MS;
    this.resetTtlMs = options.resetTtlMs ?? RESET_TTL_MS;
    this.resetThrottleMs = options.resetThrottleMs ?? RESET_THROTTLE_MS;
    this.emailChangeTtlMs = options.emailChangeTtlMs ?? EMAIL_CHANGE_TTL_MS;
    this.emailChangeThrottleMs = options.emailChangeThrottleMs ?? EMAIL_CHANGE_THROTTLE_MS;
    this.demoMode = options.demoMode ?? false;
  }

  /**
   * Creates an unverified account and sends a verification link.
   *
   * The account exists and can hold a password immediately, but it grants
   * nothing until the address is verified: an unverified account is a claim, not
   * an identity.
   *
   * In demo mode the account is created verified and nothing is sent (P13-T12):
   * see `AuthServiceOptions.demoMode` for why a demo must not depend on an inbox.
   */
  async register(input: RegisterRequest, context: RegisterContext = {}): Promise<RegisterResponse> {
    const email = normalizeEmail(input.email);

    // Before the hash and before any row: the expensive work is what an abuser
    // is buying, so the limiter has to answer first. The key is the address
    // alone — see `registerLimiter`.
    if (this.registerLimiter !== undefined) {
      await this.registerLimiter.consume(`${context.ip ?? 'unknown-ip'}|register`);
    }

    assertPasswordStrength(input.password, email);

    const passwordHash = await hashPassword(input.password);
    const locale: Locale = input.locale ?? DEFAULT_LOCALE;
    const now = this.now();

    let user: { id: string; email: string };
    try {
      const [created] = await this.db
        .insert(users)
        .values({
          email,
          passwordHash,
          name: input.name,
          locale,
          // Demo only: a visitor with no mailbox still gets a usable account.
          ...(this.demoMode ? { emailVerifiedAt: now, updatedAt: now } : {}),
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

    if (this.demoMode) {
      return { userId: user.id, requiresEmailVerification: false };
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

    await this.issueVerification({ id: user.id, email: user.email }, user.locale as Locale);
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
        status: users.status,
        deletedAt: users.deletedAt,
      })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);

    const passwordHash = user?.passwordHash ?? (await dummyPasswordHash());
    const passwordMatches = await verifyPassword(passwordHash, input.password);

    if (!user || !passwordMatches) {
      // One message, one status, one code for both failures: "no such address"
      // would confirm which addresses are registered.
      throw new AppError('INVALID_CREDENTIALS', 401, 'البريد الإلكتروني أو كلمة المرور غير صحيحة.');
    }

    /**
     * A suspended or deleted account cannot sign in.
     *
     * The password check alone was the only gate, so an account an operator
     * disabled — or deleted — kept working for as long as it had the password. The
     * refusal uses the same generic code as a wrong password: telling a caller
     * "this account is suspended" is an account-status oracle, and the person
     * affected already knows they were suspended by other means.
     */
    if (user.status !== 'active' || user.deletedAt !== null) {
      throw new AppError('INVALID_CREDENTIALS', 401, 'البريد الإلكتروني أو كلمة المرور غير صحيحة.');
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
      await this.issueVerification({ id: user.id, email: user.email }, user.locale as Locale).catch(
        (error: unknown) => {
          // Best effort: a mail or database failure must not turn the real reason
          // for the rejection (403) into a 500, and `resend-verification` is still
          // available.
          this.onBackgroundError?.(error, 'auth.login.issueVerification');
        },
      );
      throw new AppError(
        'EMAIL_NOT_VERIFIED',
        403,
        'يجب تأكيد بريدك الإلكتروني قبل تسجيل الدخول. أرسلنا لك رابطًا جديدًا.',
      );
    }

    const session = await this.sessions.create({
      userId: user.id,
      // Resolved from the database, never from the request: a client cannot ask
      // to act in a tenant it does not belong to (R: tenant identity is trusted
      // server context). A user with no membership — or only a pending one —
      // signs in with `null` and sees the pending screen instead of a workspace.
      activeTenantId: await this.activeTenantOf(user.id),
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
   *
   * **The socket goes with the session.** A ticket presented after logout is
   * already refused, but a connection opened *before* it stays authenticated: it
   * keeps its tenant rooms and goes on receiving events for a workspace the person
   * has left. Every other revocation path — password reset, suspension, removal —
   * evicts; logout was the one that did not, which the scan demonstrated. Eviction
   * is by user rather than by session because the emitter cannot address one
   * socket, and every socket that user holds came from a session this sign-out is
   * ending anyway.
   */
  async logout(sessionId: string | null): Promise<void> {
    if (sessionId === null) return;

    // Read the owner before destroying: afterwards there is nothing left to name.
    const session = await this.sessions.read(sessionId);
    await this.sessions.destroy(sessionId);

    if (session !== null) this.realtime.evictUser(session.userId);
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
    const session = await this.requireSession(sessionId);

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
   * Switches the tenant a session acts in — which the MVP refuses to do.
   *
   * Rule R1 gives a user at most one active membership, so "switch tenant" has
   * exactly two honest outcomes: the requested tenant is the one they are already
   * in (a no-op that confirms it), or it is not (a refusal). Answering 200 to an
   * arbitrary id would let a client believe it had changed something, and the
   * next request would be scoped to a tenant it never entered.
   *
   * When multi-tenant membership lands, this is the one place that changes: the
   * membership lookup below already returns every row, and only the R1 check has
   * to go.
   */
  async switchTenant(
    sessionId: string | null,
    input: SwitchTenantRequest,
  ): Promise<SwitchTenantResponse> {
    const session = await requireLiveSession(this.sessions, sessionId);

    const rows = await withUser(this.db, session.userId, (tx) =>
      tx
        .select({ tenantId: organizationMembers.tenantId, status: organizationMembers.status })
        .from(organizationMembers)
        .where(eq(organizationMembers.userId, session.userId)),
    );

    const active = rows.find((row) => row.status === 'active');
    if (!active) {
      if (rows.some((row) => row.status === 'pending')) {
        throw new AppError('MEMBERSHIP_PENDING', 403, 'طلب انضمامك ما زال قيد المراجعة.');
      }
      throw new AppError('NOT_FOUND', 404, 'لست عضوًا في أي مؤسسة بعد.');
    }

    if (active.tenantId !== input.organizationId) {
      throw new AppError(
        'SINGLE_MEMBERSHIP',
        409,
        'لا يمكن الانتقال إلى مؤسسة أخرى في هذه المرحلة: لديك عضوية فعّالة واحدة.',
      );
    }

    if (session.activeTenantId !== active.tenantId) {
      // A session opened while the request was pending carries `null`; approving
      // it is what makes it stale, and this is where it catches up.
      await this.sessions.setActiveTenant(session, active.tenantId);
    }

    return { activeTenantId: active.tenantId };
  }

  /** The tenant of the user's single active membership, if there is one. */
  private async activeTenantOf(userId: string): Promise<string | null> {
    const rows = await withUser(this.db, userId, (tx) =>
      tx
        .select({ tenantId: organizationMembers.tenantId, status: organizationMembers.status })
        .from(organizationMembers)
        .where(eq(organizationMembers.userId, userId)),
    );

    return rows.find((row) => row.status === 'active')?.tenantId ?? null;
  }

  /**
   * Starts a password reset.
   *
   * The response is the same for every caller: unknown address, deactivated
   * account, `email_invalid` flag, an existing live link inside the throttle
   * window, and a request that has just sent a mail. Only the last of those does
   * anything, and none of them is distinguishable from outside — which is the
   * whole point, since this endpoint is reachable while unauthenticated.
   *
   * The limiter is applied *before* the lookup for the same reason as on login:
   * counting after would let an attacker probe addresses for free.
   */
  async forgotPassword(
    input: ForgotPasswordRequest,
    context: PasswordResetContext = {},
  ): Promise<void> {
    const email = normalizeEmail(input.email);

    if (this.resetLimiter !== undefined) {
      await this.resetLimiter.consume(rateLimitIdentifier(context.ip, email));
    }

    const [user] = await this.db
      .select({
        id: users.id,
        email: users.email,
        locale: users.locale,
        status: users.status,
        emailInvalid: users.emailInvalid,
      })
      .from(users)
      .where(and(eq(users.email, email), isNull(users.deletedAt)))
      .limit(1);

    // A deactivated or bouncing address is treated exactly like an unknown one:
    // saying "your account is disabled" here would confirm the account exists.
    if (!user || user.status !== 'active' || user.emailInvalid) return;

    const live = await this.liveToken(user.id, 'password_reset');
    if (live !== null && this.now().getTime() - live.createdAt.getTime() < this.resetThrottleMs) {
      // The link already in the inbox is still valid; sending a second one would
      // only give an attacker a cheap way to flood the mailbox.
      return;
    }

    const locale = user.locale as Locale;
    const { rawToken, tokenId } = await this.mintToken({
      userId: user.id,
      purpose: 'password_reset',
      ttlMs: this.resetTtlMs,
      payload: null,
    });

    await this.emailQueue.enqueue({
      tenantId: null,
      to: user.email,
      template: 'password-reset',
      locale,
      entityId: tokenId,
      version: 1,
      data: {
        resetUrl: `${this.webBaseUrl}/reset-password?token=${rawToken}`,
      },
    });
  }

  /**
   * Spends a reset link and sets a new password.
   *
   * Hashing happens **outside** the transaction: Argon2id deliberately costs tens
   * of milliseconds, and holding a pooled connection for that long turns a burst
   * of resets into a queue. Safety does not depend on it — the token is claimed
   * with a conditional `used_at is null` update, so of two concurrent submissions
   * exactly one proceeds and the other gets `TOKEN_USED`.
   *
   * Every session is destroyed afterwards, with no exception for the current one.
   * That is the point of a reset: the person doing it believes someone else has
   * access, and leaving any session alive would leave that access in place.
   */
  async resetPassword(input: ResetPasswordRequest): Promise<ResetPasswordResponse> {
    const tokenHash = hashToken(input.token);
    const now = this.now();

    const [token] = await this.db
      .select()
      .from(authTokens)
      .where(and(eq(authTokens.tokenHash, tokenHash), eq(authTokens.purpose, 'password_reset')))
      .limit(1);

    if (!token) {
      throw new AppError('TOKEN_INVALID', 400, 'رابط إعادة التعيين غير صالح.');
    }
    if (token.usedAt !== null) {
      throw new AppError('TOKEN_USED', 410, 'تم استخدام رابط إعادة التعيين من قبل.');
    }
    if (token.expiresAt.getTime() <= now.getTime()) {
      throw new AppError(
        'TOKEN_EXPIRED',
        410,
        'انتهت صلاحية رابط إعادة التعيين. اطلب رابطًا جديدًا.',
      );
    }

    const [user] = await this.db
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(eq(users.id, token.userId))
      .limit(1);

    if (!user) {
      throw new AppError('TOKEN_INVALID', 400, 'رابط إعادة التعيين غير صالح.');
    }

    assertPasswordStrength(input.password, user.email);
    const passwordHash = await hashPassword(input.password);

    await this.db.transaction(async (tx) => {
      const [claimed] = await tx
        .update(authTokens)
        .set({ usedAt: now })
        .where(and(eq(authTokens.id, token.id), isNull(authTokens.usedAt)))
        .returning({ id: authTokens.id });

      if (!claimed) {
        throw new AppError('TOKEN_USED', 410, 'تم استخدام رابط إعادة التعيين من قبل.');
      }

      await tx
        .update(users)
        .set({
          passwordHash,
          // Following the link proves control of the inbox — the same proof the
          // verification mail asks for — so an account whose verification mail was
          // lost is not locked out of its own recovery.
          emailVerifiedAt: sql`coalesce(${users.emailVerifiedAt}, ${now})`,
          updatedAt: now,
        })
        .where(eq(users.id, user.id));
    });

    // Redis and PostgreSQL cannot share a transaction, so this runs after the
    // commit: the worst case is a password that changed while a session outlived
    // it by one round-trip.
    await this.sessions.destroyAllForUser(user.id);
    // The socket authenticated with a ticket derived from the session. Without
    // eviction it keeps its principal and rooms after every session is gone — a
    // second door left open by the one action meant to close all of them.
    this.realtime.evictUser(user.id);

    return { reset: true };
  }

  /**
   * Starts an email change: two confirmations, one to each address.
   *
   * The current address is asked to *allow* it, which is the control that makes a
   * stolen session useless here — an attacker holding the cookie still cannot
   * move the account without the owner's inbox. The new address is asked to
   * *prove* it, which stops a typo from parking someone else's address on the
   * account. Neither alone changes anything.
   *
   * The address is checked for availability now *and* again on the final
   * confirmation, because a day passes in between and someone else may register
   * it first.
   */
  async requestEmailChange(sessionId: string | null, input: ChangeEmailRequest): Promise<void> {
    const session = await this.requireSession(sessionId);
    const newEmail = normalizeEmail(input.newEmail);

    const [user] = await this.db
      .select({
        id: users.id,
        email: users.email,
        locale: users.locale,
        status: users.status,
        emailVerifiedAt: users.emailVerifiedAt,
      })
      .from(users)
      .where(eq(users.id, session.userId))
      .limit(1);

    if (!user) {
      throw new AppError('SESSION_EXPIRED', 401, 'انتهت الجلسة. سجّل الدخول من جديد.');
    }
    if (user.status !== 'active') {
      throw new AppError('FORBIDDEN', 403, 'هذا الحساب موقوف.');
    }
    if (user.emailVerifiedAt === null) {
      // The old-address confirmation proves nothing if nobody ever proved the old
      // address. Verify first, then change.
      throw new AppError('EMAIL_NOT_VERIFIED', 403, 'أكّد بريدك الحالي أولًا قبل تغييره.');
    }
    if (newEmail === user.email) {
      throw new AppError('VALIDATION_ERROR', 400, 'البريد الجديد مطابق للبريد الحالي.', [
        { path: 'newEmail', message: 'البريد الجديد مطابق للبريد الحالي.' },
      ]);
    }

    const [taken] = await this.db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, newEmail))
      .limit(1);

    if (taken) {
      throw new AppError('EMAIL_TAKEN', 409, 'هذا البريد الإلكتروني مسجّل بالفعل.');
    }

    const live = await this.liveToken(user.id, 'email_change');
    if (live !== null) {
      const waitMs = live.createdAt.getTime() + this.emailChangeThrottleMs - this.now().getTime();
      if (waitMs > 0) {
        // Two emails per request; an honest 429 is better than silently sending
        // nothing while claiming the request was accepted.
        throw new RateLimitExceededError(Math.max(1, Math.ceil(waitMs / 1000)));
      }
    }

    const locale = user.locale as Locale;
    const oldToken = createToken();
    const newToken = createToken();

    const { tokenId } = await this.mintToken({
      userId: user.id,
      purpose: 'email_change',
      ttlMs: this.emailChangeTtlMs,
      rawToken: newToken,
      payload: {
        newEmail,
        oldTokenHash: hashToken(oldToken),
        oldConfirmedAt: null,
        newConfirmedAt: null,
      } satisfies EmailChangePayload,
    });

    await this.emailQueue.enqueue({
      tenantId: null,
      to: user.email,
      template: 'email-change-old',
      locale,
      entityId: tokenId,
      version: 1,
      data: {
        confirmUrl: `${this.webBaseUrl}/confirm-email-change?token=${oldToken}`,
        // Named explicitly: "your address is being changed" without saying to what
        // is a warning nobody can act on.
        detail: newEmail,
      },
    });

    await this.emailQueue.enqueue({
      tenantId: null,
      to: newEmail,
      template: 'email-change-new',
      locale,
      entityId: tokenId,
      version: 1,
      data: {
        confirmUrl: `${this.webBaseUrl}/confirm-email-change?token=${newToken}`,
      },
    });
  }

  /**
   * Spends one side of an email change.
   *
   * Which side a token belongs to is decided by the row, never by the caller: the
   * new side's hash is the row's `token_hash`, the old side's lives in the
   * payload. A caller therefore cannot pair the link they hold with the other
   * side of the decision.
   *
   * Both flags are written in the same transaction that applies the change, so a
   * crash can never record "both agreed" without moving the address, or move the
   * address without recording who agreed.
   */
  async confirmEmailChange(input: ChangeEmailConfirmRequest): Promise<ChangeEmailConfirmResponse> {
    const tokenHash = hashToken(input.token);
    const now = this.now();

    return this.db.transaction(async (tx) => {
      const matches = and(
        eq(authTokens.purpose, 'email_change'),
        or(
          eq(authTokens.tokenHash, tokenHash),
          sql`${authTokens.payload} ->> 'oldTokenHash' = ${tokenHash}`,
        ),
      );

      const [token] = await tx
        .select()
        .from(authTokens)
        .where(and(matches, isNull(authTokens.usedAt)))
        .limit(1);

      if (!token) {
        // Tell "already spent" and "expired" apart from "never existed": the
        // person clicking deserves to know whether to ask for a new link.
        const [spent] = await tx
          .select({ usedAt: authTokens.usedAt, expiresAt: authTokens.expiresAt })
          .from(authTokens)
          .where(matches)
          .orderBy(desc(authTokens.createdAt))
          .limit(1);

        if (!spent) throw new AppError('TOKEN_INVALID', 400, 'رابط التأكيد غير صالح.');
        if (spent.usedAt !== null) {
          throw new AppError('TOKEN_USED', 410, 'تم استخدام رابط التأكيد من قبل.');
        }
        throw new AppError('TOKEN_EXPIRED', 410, 'انتهت صلاحية رابط التأكيد. اطلب رابطًا جديدًا.');
      }

      if (token.expiresAt.getTime() <= now.getTime()) {
        throw new AppError('TOKEN_EXPIRED', 410, 'انتهت صلاحية رابط التأكيد. اطلب رابطًا جديدًا.');
      }

      const payload = parseEmailChangePayload(token.payload);
      if (payload === null) {
        throw new AppError('TOKEN_INVALID', 400, 'رابط التأكيد غير صالح.');
      }

      const side = token.tokenHash === tokenHash ? 'new' : 'old';
      const alreadyConfirmed =
        side === 'new' ? payload.newConfirmedAt !== null : payload.oldConfirmedAt !== null;
      if (alreadyConfirmed) {
        throw new AppError('TOKEN_USED', 410, 'تم استخدام رابط التأكيد من قبل.');
      }

      const confirmedAt = now.toISOString();
      const next: EmailChangePayload =
        side === 'new'
          ? { ...payload, newConfirmedAt: confirmedAt }
          : { ...payload, oldConfirmedAt: confirmedAt };

      if (next.newConfirmedAt === null || next.oldConfirmedAt === null) {
        await tx.update(authTokens).set({ payload: next }).where(eq(authTokens.id, token.id));

        return { status: 'awaiting_other_confirmation' as const };
      }

      try {
        await tx
          .update(users)
          .set({
            email: next.newEmail,
            // The new address has just been proven, so the account's address is
            // verified by construction — and a stale bounce flag does not belong
            // on a brand-new address.
            emailVerifiedAt: now,
            emailInvalid: false,
            updatedAt: now,
          })
          .where(eq(users.id, token.userId));
      } catch (error) {
        // Someone registered the address during the confirmation window. The
        // transaction rolls back, so the change stays unapplied and the account
        // keeps its old address.
        if (isUniqueViolation(error)) {
          throw new AppError(
            'EMAIL_TAKEN',
            409,
            'هذا البريد أصبح مسجّلًا في حساب آخر. ابدأ طلب تغيير جديد.',
          );
        }
        throw error;
      }

      await tx
        .update(authTokens)
        .set({ payload: next, usedAt: now })
        .where(eq(authTokens.id, token.id));

      return { status: 'changed' as const, email: next.newEmail };
    });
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
    const { rawToken, tokenId } = await this.mintToken({
      userId: user.id,
      purpose: 'email_verification',
      ttlMs: this.verificationTtlMs,
      payload: null,
    });

    await this.emailQueue.enqueue({
      tenantId: null,
      to: user.email,
      template: 'verify-email',
      locale,
      entityId: tokenId,
      version: 1,
      data: {
        verifyUrl: `${this.webBaseUrl}/verify-email?token=${rawToken}`,
      },
    });
  }

  /**
   * Mints a single-use link: invalidates the previous live one for the purpose,
   * then stores the hash of the new one.
   *
   * The raw token is returned and then travels only in an email. Both statements
   * share a transaction so there is never a moment with zero live links, nor one
   * with two.
   */
  private async mintToken(input: {
    userId: string;
    purpose: AuthTokenPurpose;
    ttlMs: number;
    /** Storage payload; `null` for purposes that need none. */
    payload: Record<string, unknown> | null;
    /** The raw token to store the hash of; a fresh one is minted when omitted. */
    rawToken?: string;
  }): Promise<{ rawToken: string; tokenHash: string; tokenId: string }> {
    const rawToken = input.rawToken ?? createToken();
    const tokenHash = hashToken(rawToken);
    const now = this.now();

    const [created] = await this.db.transaction(async (tx) => {
      await tx
        .delete(authTokens)
        .where(
          and(
            eq(authTokens.userId, input.userId),
            eq(authTokens.purpose, input.purpose),
            isNull(authTokens.usedAt),
          ),
        );

      return tx
        .insert(authTokens)
        .values({
          userId: input.userId,
          purpose: input.purpose,
          tokenHash,
          payload: input.payload,
          expiresAt: new Date(now.getTime() + input.ttlMs),
          createdAt: now,
        })
        .returning({ id: authTokens.id });
    });

    if (!created) throw new Error('mintToken: insert returned no row');

    return { rawToken, tokenHash, tokenId: created.id };
  }

  /** The user's unspent token for a purpose, if one exists. */
  private async liveToken(
    userId: string,
    purpose: AuthTokenPurpose,
  ): Promise<{ createdAt: Date } | null> {
    const [row] = await this.db
      .select({ createdAt: authTokens.createdAt })
      .from(authTokens)
      .where(
        and(
          eq(authTokens.userId, userId),
          eq(authTokens.purpose, purpose),
          isNull(authTokens.usedAt),
        ),
      )
      .limit(1);

    return row ?? null;
  }

  /**
   * Resolves a session id to a live session, or rejects.
   *
   * Delegates to the shared helper so every module answers 401 identically; see
   * `lib/require-session.ts`.
   */
  private async requireSession(sessionId: string | null): Promise<Session> {
    return requireLiveSession(this.sessions, sessionId);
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

/**
 * Reads an email-change payload out of JSONB.
 *
 * `payload` is `unknown` at the type level, and a hand-edited or skew-written row
 * must fail closed rather than reach `next.newEmail` as `undefined` — which would
 * otherwise write `undefined` into a `not null` column and surface as a 500 two
 * steps later.
 */
function parseEmailChangePayload(value: unknown): EmailChangePayload | null {
  if (typeof value !== 'object' || value === null) return null;
  const candidate = value as Record<string, unknown>;

  const newEmail = candidate['newEmail'];
  const oldTokenHash = candidate['oldTokenHash'];
  const oldConfirmedAt = candidate['oldConfirmedAt'];
  const newConfirmedAt = candidate['newConfirmedAt'];

  if (typeof newEmail !== 'string' || typeof oldTokenHash !== 'string') return null;
  if (oldConfirmedAt !== null && typeof oldConfirmedAt !== 'string') return null;
  if (newConfirmedAt !== null && typeof newConfirmedAt !== 'string') return null;

  return {
    newEmail,
    oldTokenHash,
    oldConfirmedAt: oldConfirmedAt as string | null,
    newConfirmedAt: newConfirmedAt as string | null,
  };
}

function isUniqueViolation(error: unknown): boolean {
  for (let current = error as { code?: unknown; cause?: unknown } | undefined; current;) {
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
