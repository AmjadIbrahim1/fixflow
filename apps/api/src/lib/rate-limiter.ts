import { AppError } from '@fixflow/shared';

/**
 * A fixed-window attempt counter, kept in Redis.
 *
 * Used to throttle login attempts. The counter is keyed by *IP + email*, not by
 * either alone:
 *
 *   - by IP only, one attacker behind a shared NAT locks out everyone in that
 *     office, and a distributed attack is not slowed at all;
 *   - by email only, an attacker locks a victim out of their own account at will.
 *
 * The pair means one address is attacked at most `limit` times from one address
 * per window, and a victim's other devices and locations are unaffected.
 *
 * There is deliberately **no account lockout**. A lockout converts a guessing
 * attack into a denial-of-service tool: anyone who knows an address can disable
 * it. Throttling slows the attacker without giving them a switch to turn someone
 * else's account off.
 *
 * Fixed window, not sliding: a fixed window can allow a burst of up to `2 ×
 * limit` across a boundary, which for a 10-per-15-minutes login limiter is an
 * acceptable trade for one `INCR` per attempt instead of a sorted set of every
 * timestamp.
 */
export interface RateLimitRedisClient {
  incr(key: string): Promise<number>;
  pexpire(key: string, milliseconds: number): Promise<number>;
  /** Remaining TTL in milliseconds: `-1` no expiry, `-2` key vanished. */
  pttl(key: string): Promise<number>;
}

export interface RateLimitOptions {
  /** Human-readable bucket name, part of the Redis key. */
  name: string;
  /** Attempts allowed per window. */
  limit: number;
  windowMs: number;
}

/**
 * What an allowed attempt is told. There is no `allowed: false` shape: a rejected
 * attempt throws instead (see `consume`), so this type cannot be misread as
 * "check me later".
 */
export interface RateLimitDecision {
  /** Attempts left in the current window (never negative). */
  remaining: number;
  /** Milliseconds until the window resets. */
  resetInMs: number;
}

/**
 * Thrown instead of a generic `RATE_LIMITED` so the HTTP layer can send a
 * standards-compliant `Retry-After` header: a client that is told to wait needs
 * to know how long, and guessing wastes its retries.
 */
export class RateLimitExceededError extends AppError {
  constructor(readonly retryAfterSeconds: number) {
    super(
      'RATE_LIMITED',
      429,
      'محاولات كثيرة جدًا. انتظر قليلاً ثم حاول مرة أخرى.',
      undefined,
      // `Retry-After` is the difference between a client that waits and one that
      // hammers the endpoint for the rest of the window.
      { 'Retry-After': String(retryAfterSeconds) },
    );
  }
}

/** Redis is unreachable, so attempts cannot be counted. */
export class RateLimitUnavailableError extends AppError {
  constructor(cause: unknown) {
    super(
      'RATE_LIMIT_UNAVAILABLE',
      503,
      'خدمة الحماية من المحاولات المتكررة غير متاحة حاليًا.',
    );
    (this as { cause?: unknown }).cause = cause;
  }
}

export class RateLimiter {
  private readonly name: string;
  private readonly limit: number;
  private readonly windowMs: number;

  constructor(
    private readonly redis: RateLimitRedisClient,
    options: RateLimitOptions,
  ) {
    this.name = options.name;
    this.limit = options.limit;
    this.windowMs = options.windowMs;
  }

  /**
   * Records one attempt and reports the remaining allowance.
   *
   * The attempt is counted *before* it is judged, so the `limit + 1`-th attempt
   * in a window is the first rejected one — an off-by-one in the other direction
   * would silently allow one extra guess per window.
   *
   * A rejected attempt throws `RateLimitExceededError` rather than returning
   * `allowed: false`, so no caller can forget the check and carry on.
   *
   * A Redis failure is surfaced as 503 rather than swallowed. Failing open would
   * mean an attacker who can induce an outage gets unlimited guesses; failing
   * closed is safe here because login cannot succeed without Redis anyway (the
   * session itself lives there), so the outage is already fatal to the request.
   */
  async consume(identifier: string): Promise<RateLimitDecision> {
    const key = `rl:${this.name}:${identifier}`;

    let used: number;
    let resetInMs = this.windowMs;
    try {
      used = await this.redis.incr(key);
      if (used === 1) {
        await this.redis.pexpire(key, this.windowMs);
      } else {
        // Report the *real* remaining time: `Retry-After` computed from the full
        // window would tell a client to wait longer than it has to.
        const ttl = await this.redis.pttl(key);
        if (ttl > 0) resetInMs = ttl;
      }
    } catch (error) {
      throw new RateLimitUnavailableError(error);
    }

    const remaining = Math.max(0, this.limit - used);
    if (used > this.limit) {
      // `Retry-After` is whole seconds and must be at least 1: `0` invites an
      // immediate retry the limiter would reject again.
      throw new RateLimitExceededError(Math.max(1, Math.ceil(resetInMs / 1000)));
    }

    return { remaining, resetInMs };
  }
}
