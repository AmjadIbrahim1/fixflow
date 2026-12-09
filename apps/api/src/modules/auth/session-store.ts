import { randomBytes } from 'node:crypto';

import { AppError } from '@fixflow/shared';

/**
 * Server-side session storage.
 *
 * Sessions live in Redis rather than in a signed cookie for one reason: logout
 * and "sign out everywhere" have to actually take effect. A self-contained token
 * cannot be revoked before it expires, so a stolen session would stay valid for
 * its full lifetime no matter what the user did.
 *
 * The identifier is 32 random bytes, base64url-encoded. It is opaque: nothing
 * about the user, the tenant, or the expiry is encoded in it, so there is no way
 * to learn anything by looking at one, and no way to mint one by knowing a
 * secret. An attacker guessing a valid id has a 2^-256 chance.
 *
 * Every failure to reach Redis is surfaced as `SESSION_STORE_UNAVAILABLE`
 * (503). It is never swallowed into "no session": an outage must not silently
 * turn every authenticated request into an anonymous one, because the anonymous
 * path is exactly where authorization is weakest.
 */

/** Lifetime of an unused session: seven days. */
export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

/**
 * How rarely activity may rewrite the session payload.
 *
 * `lastSeenAt` only needs to be accurate enough to show "active 3 minutes ago"
 * and to decide whether an idle session is stale, so writing it on every request
 * would put a Redis round-trip on the hot path of the entire API for no gain.
 */
export const SESSION_TOUCH_INTERVAL_MS = 60_000;

const SESSION_KEY_PREFIX = 'sess:';
const USER_INDEX_PREFIX = 'user_sessions:';

/**
 * The slice of Redis this module needs.
 *
 * Declared structurally rather than as `Redis` so tests can substitute an
 * in-memory implementation without a container, and so the store cannot
 * accidentally grow a dependency on a command nobody has verified.
 */
export interface SessionRedisClient {
  get(key: string): Promise<string | null>;
  set(
    key: string,
    value: string,
    mode: 'EX',
    ttlSeconds: number,
    condition?: 'NX' | 'XX',
  ): Promise<unknown>;
  del(...keys: string[]): Promise<number>;
  expire(key: string, ttlSeconds: number): Promise<number>;
  sadd(key: string, ...members: string[]): Promise<number>;
  srem(key: string, ...members: string[]): Promise<number>;
  smembers(key: string): Promise<string[]>;
}

export interface CreateSessionInput {
  userId: string;
  activeTenantId?: string | null;
  ip?: string;
  userAgent?: string;
}

export interface Session {
  id: string;
  userId: string;
  activeTenantId: string | null;
  createdAt: string;
  lastSeenAt: string;
  ip?: string;
  userAgent?: string;
}

export interface SessionStoreOptions {
  ttlSeconds?: number;
  /** Injectable clock; tests advance it instead of sleeping. */
  now?: () => Date;
  generateId?: () => string;
}

interface StoredSession {
  userId: string;
  activeTenantId: string | null;
  createdAt: string;
  lastSeenAt: string;
  ip?: string;
  userAgent?: string;
}

export function createSessionId(): string {
  return randomBytes(32).toString('base64url');
}

export class SessionStore {
  private readonly ttlSeconds: number;
  private readonly now: () => Date;
  private readonly generateId: () => string;

  constructor(
    private readonly redis: SessionRedisClient,
    options: SessionStoreOptions = {},
  ) {
    this.ttlSeconds = options.ttlSeconds ?? SESSION_TTL_SECONDS;
    this.now = options.now ?? (() => new Date());
    this.generateId = options.generateId ?? createSessionId;
  }

  /**
   * Creates a session and indexes it under its user, so "sign out everywhere"
   * does not need a Redis `SCAN` over every key in the instance.
   */
  async create(input: CreateSessionInput): Promise<Session> {
    const id = this.generateId();
    const timestamp = this.now().toISOString();

    const stored: StoredSession = {
      userId: input.userId,
      activeTenantId: input.activeTenantId ?? null,
      createdAt: timestamp,
      lastSeenAt: timestamp,
      ...(input.ip !== undefined ? { ip: input.ip } : {}),
      ...(input.userAgent !== undefined ? { userAgent: input.userAgent } : {}),
    };

    await this.guard(async () => {
      await this.redis.set(sessionKey(id), JSON.stringify(stored), 'EX', this.ttlSeconds);
      await this.redis.sadd(userIndexKey(stored.userId), id);
      // Without this the index would outlive the sessions it points at and grow
      // forever, since Redis expires keys, not set members.
      await this.redis.expire(userIndexKey(stored.userId), this.ttlSeconds);
    });

    return { id, ...stored };
  }

  /**
   * Reads a session, or `null` when it is absent or expired.
   *
   * An unparseable payload is deleted and reported as absent. It can only be
   * produced by a version skew or a hand-edit, and neither is worth a permanent
   * 500 for every request made with that cookie.
   */
  async read(id: string): Promise<Session | null> {
    if (id === '') return null;

    const raw = await this.guard(() => this.redis.get(sessionKey(id)));
    if (raw === null) return null;

    const stored = parseStoredSession(raw);
    if (stored === null) {
      await this.guard(() => this.redis.del(sessionKey(id)));
      return null;
    }

    return { id, ...stored };
  }

  /**
   * Records activity: extends the session's TTL and moves `lastSeenAt`.
   *
   * Called by the auth middleware on a throttle (see `SESSION_TOUCH_INTERVAL_MS`)
   * rather than on every request, because a write per request would make Redis
   * the throughput ceiling of the whole API for no security benefit.
   */
  async touch(session: Session): Promise<Session> {
    const lastSeenAt = this.now().toISOString();
    const stored: StoredSession = {
      userId: session.userId,
      activeTenantId: session.activeTenantId,
      createdAt: session.createdAt,
      lastSeenAt,
      ...(session.ip !== undefined ? { ip: session.ip } : {}),
      ...(session.userAgent !== undefined ? { userAgent: session.userAgent } : {}),
    };

    await this.guard(async () => {
      // XX: only extend a session that still exists. An unconditional SET here
      // could recreate a session that logout or destroyAllForUser deleted while
      // this request was in flight. Re-indexing the id keeps a resurrected-key
      // window closed even if another writer removed the set member.
      const written = await this.redis.set(
        sessionKey(session.id),
        JSON.stringify(stored),
        'EX',
        this.ttlSeconds,
        'XX',
      );
      if (written === null) {
        throw new AppError('SESSION_EXPIRED', 401, 'انتهت الجلسة. سجّل الدخول من جديد.');
      }
      await this.redis.sadd(userIndexKey(session.userId), session.id);
      await this.redis.expire(userIndexKey(session.userId), this.ttlSeconds);
    });

    return { ...stored, id: session.id };
  }

  /** Destroys one session. Absent is not an error: logging out twice is fine. */
  async destroy(id: string): Promise<void> {
    const session = await this.read(id);
    if (session === null) return;

    await this.guard(async () => {
      await this.redis.del(sessionKey(id));
      await this.redis.srem(userIndexKey(session.userId), id);
    });
  }

  /**
   * Re-points a live session at a tenant.
   *
   * Used when a session created before a membership existed has to pick it up
   * (login resolves the active tenant, and a session opened while pending learns
   * the tenant once approved). The session id is deliberately unchanged: the
   * browser is holding that cookie, and minting a new id would silently sign every
   * other tab out for a change that is not a security event.
   *
   * The TTL is rewritten with the payload, so the session does not become
   * immortal through repeated calls.
   */
  async setActiveTenant(session: Session, activeTenantId: string | null): Promise<Session> {
    const stored: StoredSession = {
      userId: session.userId,
      activeTenantId,
      createdAt: session.createdAt,
      lastSeenAt: session.lastSeenAt,
      ...(session.ip !== undefined ? { ip: session.ip } : {}),
      ...(session.userAgent !== undefined ? { userAgent: session.userAgent } : {}),
    };

    await this.guard(async () => {
      // Same compare-and-set as `touch`: a revoked session must stay revoked
      // rather than being re-created by a tenant switch that read it earlier.
      const written = await this.redis.set(
        sessionKey(session.id),
        JSON.stringify(stored),
        'EX',
        this.ttlSeconds,
        'XX',
      );
      if (written === null) {
        throw new AppError('SESSION_EXPIRED', 401, 'انتهت الجلسة. سجّل الدخول من جديد.');
      }
      // The per-user index is what `destroyAllForUser` reads, and a set has no
      // per-member expiry: if this key lapses while the session key lives, a
      // password change or a member removal finds no ids and leaves the stale
      // session working for the rest of its lifetime. Both are refreshed together.
      await this.redis.sadd(userIndexKey(session.userId), session.id);
      await this.redis.expire(userIndexKey(session.userId), this.ttlSeconds);
    });

    return { ...stored, id: session.id };
  }

  /**
   * Destroys every session belonging to a user, optionally keeping the current
   * one. Used by logout-everywhere, by a password change, and by an admin
   * suspending a member.
   *
   * Returns how many sessions were destroyed, which the caller logs: a user who
   * "signed out everywhere" and sees `0` is a different story from one who sees
   * `4`.
   */
  async destroyAllForUser(userId: string, exceptSessionId?: string): Promise<number> {
    const ids = await this.guard(() => this.redis.smembers(userIndexKey(userId)));
    const doomed = ids.filter((id) => id !== exceptSessionId);
    if (doomed.length === 0) return 0;

    await this.guard(async () => {
      await this.redis.del(...doomed.map(sessionKey));
      await this.redis.srem(userIndexKey(userId), ...doomed);
    });

    return doomed.length;
  }

  /**
   * Converts any transport failure into the module's own error.
   *
   * `AppError` is re-thrown untouched so a deliberate 503 is not relabelled, and
   * the original error is kept as `cause` for the log line.
   */
  private async guard<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof AppError) throw error;
      const unavailable = new AppError(
        'SESSION_STORE_UNAVAILABLE',
        503,
        'The session store is not reachable.',
      );
      // Kept for the log line; the response envelope stays free of driver detail.
      (unavailable as { cause?: unknown }).cause = error;
      throw unavailable;
    }
  }
}

function sessionKey(id: string): string {
  return `${SESSION_KEY_PREFIX}${id}`;
}

function userIndexKey(userId: string): string {
  return `${USER_INDEX_PREFIX}${userId}`;
}

function parseStoredSession(raw: string): StoredSession | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (typeof parsed !== 'object' || parsed === null) return null;
  const candidate = parsed as Record<string, unknown>;

  if (typeof candidate['userId'] !== 'string') return null;
  if (typeof candidate['createdAt'] !== 'string') return null;
  if (typeof candidate['lastSeenAt'] !== 'string') return null;

  const activeTenantId = candidate['activeTenantId'];
  if (activeTenantId !== null && typeof activeTenantId !== 'string') return null;

  return {
    userId: candidate['userId'],
    activeTenantId: activeTenantId as string | null,
    createdAt: candidate['createdAt'],
    lastSeenAt: candidate['lastSeenAt'],
    ...(typeof candidate['ip'] === 'string' ? { ip: candidate['ip'] } : {}),
    ...(typeof candidate['userAgent'] === 'string' ? { userAgent: candidate['userAgent'] } : {}),
  };
}
