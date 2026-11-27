import { describe, expect, it } from 'vitest';

import {
  SESSION_TTL_SECONDS,
  SessionStore,
  createSessionId,
  type SessionRedisClient,
} from './session-store.js';

/**
 * An in-memory stand-in for Redis, including its expiry behaviour.
 *
 * The store's contract is mostly about time (TTL, sliding refresh) and about
 * failure (an unreachable store), and both are much easier to assert against a
 * clock the test controls than against a container. `failWith` turns the
 * instance into a dead connection mid-test.
 */
class FakeRedis implements SessionRedisClient {
  readonly strings = new Map<string, { value: string; expiresAt: number }>();
  readonly sets = new Map<string, Set<string>>();

  now = 0;
  failWith: Error | null = null;

  private tick(): void {
    if (this.failWith) throw this.failWith;
  }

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

  async set(key: string, value: string, mode: 'EX', ttlSeconds: number): Promise<unknown> {
    this.tick();
    expect(mode).toBe('EX');
    this.strings.set(key, { value, expiresAt: this.now + ttlSeconds * 1000 });
    return 'OK';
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

function buildStore(redis: FakeRedis, ttlSeconds = SESSION_TTL_SECONDS) {
  return new SessionStore(redis, {
    ttlSeconds,
    now: () => new Date(1_700_000_000_000 + redis.now),
    generateId: () => `fixed-${redis.strings.size}`,
  });
}

describe('SessionStore', () => {
  it('round-trips a created session', async () => {
    const redis = new FakeRedis();
    const store = buildStore(redis);

    const created = await store.create({
      userId: 'user-1',
      activeTenantId: 'tenant-1',
      ip: '203.0.113.7',
      userAgent: 'Mozilla/5.0 (test)',
    });
    const read = await store.read(created.id);

    expect(read).toEqual(created);
    expect(read?.activeTenantId).toBe('tenant-1');
    expect(redis.strings.has(`sess:${created.id}`)).toBe(true);
    expect(await redis.smembers('user_sessions:user-1')).toEqual([created.id]);
  });

  it('reports an expired session as absent instead of stale data', async () => {
    const redis = new FakeRedis();
    const store = buildStore(redis, 60);

    const created = await store.create({ userId: 'user-1' });
    redis.now += 61_000;

    expect(await store.read(created.id)).toBeNull();
  });

  it('extends the lifetime of a touched session', async () => {
    const redis = new FakeRedis();
    const store = buildStore(redis, 60);

    const created = await store.create({ userId: 'user-1' });
    redis.now += 50_000;
    const touched = await store.touch(created);
    redis.now += 50_000;

    // 100s after creation, past the original 60s window: still alive because
    // the touch at 50s restarted the clock.
    expect(await store.read(created.id)).not.toBeNull();
    expect(touched.lastSeenAt).not.toBe(created.lastSeenAt);
  });

  it('destroys every session for a user except the one asked to keep', async () => {
    const redis = new FakeRedis();
    const store = buildStore(redis);

    const tablet = await store.create({ userId: 'user-1' });
    const phone = await store.create({ userId: 'user-1' });
    const laptop = await store.create({ userId: 'user-1' });
    const other = await store.create({ userId: 'user-2' });

    const destroyed = await store.destroyAllForUser('user-1', laptop.id);

    expect(destroyed).toBe(2);
    expect(await store.read(tablet.id)).toBeNull();
    expect(await store.read(phone.id)).toBeNull();
    expect(await store.read(laptop.id)).not.toBeNull();
    // Another user's session is never in scope, even by accident.
    expect(await store.read(other.id)).not.toBeNull();
    expect(await redis.smembers('user_sessions:user-1')).toEqual([laptop.id]);
  });

  it('fails loudly with 503 when the store is unreachable', async () => {
    const redis = new FakeRedis();
    const store = buildStore(redis);
    await store.create({ userId: 'user-1' });

    redis.failWith = new Error('ECONNREFUSED 127.0.0.1:6379');

    // The point of this test: an outage must not be mistaken for "no session",
    // which would silently downgrade every request to anonymous.
    await expect(store.read('any-id')).rejects.toMatchObject({
      code: 'SESSION_STORE_UNAVAILABLE',
      status: 503,
    });
    await expect(store.create({ userId: 'user-2' })).rejects.toMatchObject({
      code: 'SESSION_STORE_UNAVAILABLE',
    });
    await expect(store.destroyAllForUser('user-1')).rejects.toMatchObject({
      code: 'SESSION_STORE_UNAVAILABLE',
    });
  });

  it('discards a session payload it cannot parse', async () => {
    const redis = new FakeRedis();
    const store = buildStore(redis);
    const created = await store.create({ userId: 'user-1' });

    redis.strings.set(`sess:${created.id}`, { value: '{not json', expiresAt: 9_999_999_999_999 });

    expect(await store.read(created.id)).toBeNull();
    expect(redis.strings.has(`sess:${created.id}`)).toBe(false);
  });

  it('treats logging out twice as a no-op rather than an error', async () => {
    const redis = new FakeRedis();
    const store = buildStore(redis);
    const created = await store.create({ userId: 'user-1' });

    await store.destroy(created.id);
    await expect(store.destroy(created.id)).resolves.toBeUndefined();
    expect(await store.read(created.id)).toBeNull();
  });

  it('mints opaque 256-bit identifiers', () => {
    const ids = new Set(Array.from({ length: 100 }, () => createSessionId()));

    expect(ids.size).toBe(100);
    for (const id of ids) {
      // 32 bytes base64url-encoded, no padding.
      expect(id).toMatch(/^[A-Za-z0-9_-]{43}$/);
    }
  });
});
