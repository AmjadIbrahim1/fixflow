import { describe, expect, it } from 'vitest';

import { FakeRedis } from '../../test/helpers/fake-redis.js';

import { TenantCache, tenantCacheKey } from './tenant-cache.js';

/**
 * The tenant-scoped read cache (P9-T1).
 *
 * Every property under test is about *keys and time*: a key must carry its tenant
 * (edge Q30), a value must stop being served when its TTL closes, and a write must
 * be visible on the very next read rather than sixty seconds later (edge Q94).
 * Redis being unreachable must degrade to computing, because a dashboard that
 * answers 500 while the database is healthy is a worse dashboard.
 */
const TENANT_A = '01a222a6-d2fd-71be-8e69-99492fb06c51';
const TENANT_B = '01a333b7-e3ae-72cf-9f7a-00503gc17d62';

function build(): { cache: TenantCache; redis: FakeRedis; errors: unknown[] } {
  const redis = new FakeRedis();
  const errors: unknown[] = [];
  const cache = new TenantCache(redis, {
    ttlSeconds: 60,
    onError: (error) => errors.push(error),
  });
  return { cache, redis, errors };
}

describe('TenantCache', () => {
  it('computes once and serves the cached value inside the TTL', async () => {
    const { cache } = build();
    let computed = 0;
    const produce = async (): Promise<{ value: number }> => {
      computed += 1;
      return { value: computed };
    };

    expect(await cache.remember(TENANT_A, 'dashboard', produce)).toEqual({ value: 1 });
    expect(await cache.remember(TENANT_A, 'dashboard', produce)).toEqual({ value: 1 });
    expect(computed).toBe(1);
  });

  it('recomputes once the TTL has closed', async () => {
    const { cache, redis } = build();
    let computed = 0;
    const produce = async (): Promise<number> => {
      computed += 1;
      return computed;
    };

    expect(await cache.remember(TENANT_A, 'dashboard', produce)).toBe(1);
    redis.now += 60_000;
    expect(await cache.remember(TENANT_A, 'dashboard', produce)).toBe(2);
  });

  it('makes a write visible immediately after touch, not after the TTL', async () => {
    const { cache } = build();
    let computed = 0;
    const produce = async (): Promise<number> => {
      computed += 1;
      return computed;
    };

    expect(await cache.remember(TENANT_A, 'dashboard', produce)).toBe(1);
    await cache.touch(TENANT_A);
    expect(await cache.remember(TENANT_A, 'dashboard', produce)).toBe(2);
  });

  it('never serves one tenant’s value to another', async () => {
    const { cache } = build();
    const produce = async (tenant: string): Promise<string> => tenant;

    await cache.remember(TENANT_A, 'dashboard', () => produce('A'));
    await cache.remember(TENANT_B, 'dashboard', () => produce('B'));
    expect(await cache.remember(TENANT_A, 'dashboard', () => produce('A'))).toBe('A');
    expect(await cache.remember(TENANT_B, 'dashboard', () => produce('B'))).toBe('B');
  });

  it('degrades to computing when Redis is unreachable, and says so', async () => {
    const { cache, redis, errors } = build();
    redis.failWith = new Error('ECONNREFUSED');

    expect(await cache.remember(TENANT_A, 'dashboard', async () => ({ value: 42 }))).toEqual({
      value: 42,
    });
    await cache.touch(TENANT_A);
    expect(errors.length).toBeGreaterThan(0);
  });

  it('builds keys that start with the tenant, so one prefix can never collide', () => {
    expect(tenantCacheKey(TENANT_A, 'dashboard', '3')).toBe(`cache:${TENANT_A}:dashboard:3`);
    expect(tenantCacheKey(TENANT_A, 'dashboard', '3')).not.toBe(
      tenantCacheKey(TENANT_B, 'dashboard', '3'),
    );
  });
});
