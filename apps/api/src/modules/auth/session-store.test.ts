import { describe, expect, it } from 'vitest';

import { FakeRedis } from '../../../test/helpers/fake-redis.js';

import { SESSION_TTL_SECONDS, SessionStore, createSessionId } from './session-store.js';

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

  it('refuses to resurrect a session a stale touch read before logout', async () => {
    const redis = new FakeRedis();
    const store = buildStore(redis);
    const created = await store.create({ userId: 'user-1' });
    const stale = { ...created };

    await store.destroy(created.id);
    await expect(store.touch(stale)).rejects.toMatchObject({ code: 'SESSION_EXPIRED' });

    // The stale write must not re-create the key or hide it from the index.
    expect(await store.read(created.id)).toBeNull();
    expect(redis.sets.get(`user_sessions:user-1`)?.has(created.id) ?? false).toBe(false);
  });

  it('re-points a live session at a tenant without losing it', async () => {
    const redis = new FakeRedis();
    const store = buildStore(redis);
    const created = await store.create({ userId: 'user-1', activeTenantId: null });

    const moved = await store.setActiveTenant(created, 'tenant-1');

    expect(moved.activeTenantId).toBe('tenant-1');
    // The identity, the creation time, and the key itself are untouched: the
    // browser keeps the cookie it already holds.
    expect(moved.id).toBe(created.id);
    expect(moved.createdAt).toBe(created.createdAt);

    const read = await store.read(created.id);
    expect(read?.activeTenantId).toBe('tenant-1');
    expect(read?.userId).toBe('user-1');
  });
});
