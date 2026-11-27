import { createHash, randomBytes } from 'node:crypto';


import { authTokens, users, type Database } from '@fixflow/db';
import { AppError, directionOf, type Locale } from '@fixflow/shared';
import { and, eq, isNull } from 'drizzle-orm';


import { assertPasswordStrength, hashPassword } from './password.js';

import type { EmailQueue } from '../../lib/email-queue.js';
import type {
  RegisterRequest,
  RegisterResponse,
  ResendVerificationRequest,
  VerifyEmailRequest,
  VerifyEmailResponse,
} from '@fixflow/contracts';

/**
 * Registration and email verification.
 *
 * Two rules shape this whole file.
 *
 * 1. **Nothing tells an anonymous caller whether an address exists.** `register`
 *    is the one exception, because creating an account with a taken address is
 *    impossible to hide — the person needs to know to sign in instead. `resend`
 *    answers identically whether the address is known, already verified, or
 *    throttled, so it cannot be used to enumerate accounts.
 *
 * 2. **A verification link works exactly once.** The token row is marked used in
 *    the same transaction that marks the address verified, so a second click
 *    cannot re-verify, and a replay after the account is deleted cannot resurrect
 *    anything.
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

export interface AuthServiceOptions {
  db: Database;
  emailQueue: EmailQueue;
  /** Where the verification link points, e.g. `https://app.fixflow.example`. */
  webBaseUrl: string;
  now?: () => Date;
  verificationTtlMs?: number;
  resendThrottleMs?: number;
}

export class AuthService {
  private readonly db: Database;
  private readonly emailQueue: EmailQueue;
  private readonly webBaseUrl: string;
  private readonly now: () => Date;
  private readonly verificationTtlMs: number;
  private readonly resendThrottleMs: number;

  constructor(options: AuthServiceOptions) {
    this.db = options.db;
    this.emailQueue = options.emailQueue;
    this.webBaseUrl = options.webBaseUrl.replace(/\/+$/, '');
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
