import { expect } from 'vitest';

import type { RateLimitRedisClient } from '../../src/lib/rate-limiter.js';
import type { SessionRedisClient } from '../../src/modules/auth/session-store.js';

/**
 * An in-memory stand-in for Redis, covering exactly the commands the session
 * store and the rate limiter issue — including expiry, which is half of what
 * both of them are about.
 *
 * Why a fake and not a container: every interesting property of these two
 * components is about *time* (TTL, sliding refresh, window reset) and about
 * *failure* (an unreachable store). A real Redis would make those tests slow and
 * unable to control the clock; the wire protocol is not what is under test. The
 * commands themselves are exercised against a real server in the integration
 * environment.
 *
 * `failWith` turns an instance into a dead connection mid-test, which is how the
 * "store is down" paths get covered.
 */
export class FakeRedis implements SessionRedisClient, RateLimitRedisClient {
  readonly strings = new Map<string, { value: string; expiresAt: number }>();
  readonly sets = new Map<string, Set<string>>();

  /** Milliseconds since an arbitrary epoch; advance it to move time. */
  now = 0;
  failWith: Error | null = null;

  private tick(): void {
    if (this.failWith) throw this.failWith;
  }

  /** Drops expired keys, the way Redis' lazy expiry would on access. */
  private sweep(): void {
    for (const [key, entry] of this.strings) {
      if (entry.expiresAt <= this.now) this.strings.delete(key);
    }
  }

  async get(key: string): Promise<string | null> {
    this.tick();
    this.sweep();
    return this.strings.get(key)?.value ?? null;
  }

  async set(
    key: string,
    value: string,
    mode: 'EX',
    ttlSeconds: number,
    condition?: 'NX' | 'XX',
  ): Promise<unknown> {
    this.tick();
    expect(mode).toBe('EX');
    this.sweep();
    if (condition === 'XX' && !this.strings.has(key)) return null;
    if (condition === 'NX' && this.strings.has(key)) return null;
    this.strings.set(key, { value, expiresAt: this.now + ttlSeconds * 1000 });
    return 'OK';
  }

  /**
   * GETDEL is a single round trip, so two racing consumers cannot both read the
   * same one-time ticket. The fake must therefore remove the key before the
   * caller can observe the value, exactly like the server.
   */
  async getdel(key: string): Promise<string | null> {
    this.tick();
    this.sweep();
    const entry = this.strings.get(key);
    if (entry === undefined) return null;
    this.strings.delete(key);
    return entry.value;
  }

  async del(...keys: string[]): Promise<number> {
    this.tick();
    let removed = 0;
    for (const key of keys) {
      if (this.strings.delete(key)) removed += 1;
      this.sets.delete(key);
    }
    return removed;
  }

  async expire(key: string, ttlSeconds: number): Promise<number> {
    this.tick();
    const entry = this.strings.get(key);
    if (entry) {
      entry.expiresAt = this.now + ttlSeconds * 1000;
      return 1;
    }
    if (this.sets.has(key)) return 1;
    return 0;
  }

  async incr(key: string): Promise<number> {
    this.tick();
    this.sweep();
    const entry = this.strings.get(key);
    // A counter with no expiry is a memory leak, but `pexpire` always follows the
    // first `incr` in `RateLimiter.consume`; keep the missing TTL visible rather
    // than inventing one here.
    const next = entry === undefined ? 1 : Number(entry.value) + 1;
    this.strings.set(key, { value: String(next), expiresAt: entry?.expiresAt ?? Infinity });
    return next;
  }

  async pexpire(key: string, milliseconds: number): Promise<number> {
    this.tick();
    const entry = this.strings.get(key);
    if (!entry) return 0;
    entry.expiresAt = this.now + milliseconds;
    return 1;
  }

  async pttl(key: string): Promise<number> {
    this.tick();
    this.sweep();
    const entry = this.strings.get(key);
    if (!entry) return -2;
    if (entry.expiresAt === Infinity) return -1;
    return Math.max(0, entry.expiresAt - this.now);
  }

  async sadd(key: string, ...members: string[]): Promise<number> {
    this.tick();
    const set = this.sets.get(key) ?? new Set<string>();
    const before = set.size;
    for (const member of members) set.add(member);
    this.sets.set(key, set);
    return set.size - before;
  }

  async srem(key: string, ...members: string[]): Promise<number> {
    this.tick();
    const set = this.sets.get(key);
    if (!set) return 0;
    let removed = 0;
    for (const member of members) {
      if (set.delete(member)) removed += 1;
    }
    return removed;
  }

  async smembers(key: string): Promise<string[]> {
    this.tick();
    return [...(this.sets.get(key) ?? [])];
  }
}
