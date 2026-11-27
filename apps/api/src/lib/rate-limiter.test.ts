import { describe, expect, it } from 'vitest';

import { FakeRedis } from '../../test/helpers/fake-redis.js';

import {
  RateLimitExceededError,
  RateLimiter,
  RateLimitUnavailableError,
} from './rate-limiter.js';


/**
 * The limiter exists to bound guessing, so the tests are about the boundary: how
 * many attempts pass, what the refused one says, and what happens when Redis is
 * gone. `FakeRedis` lets the window be advanced without waiting.
 */
describe('RateLimiter', () => {
  const options = { name: 'auth.login', limit: 3, windowMs: 60_000 };

  function build(redis = new FakeRedis()) {
    return { redis, limiter: new RateLimiter(redis, options) };
  }

  it('allows exactly `limit` attempts and reports what is left', async () => {
    const { limiter } = build();

    await expect(limiter.consume('ip|a@test')).resolves.toMatchObject({ remaining: 2 });
    await expect(limiter.consume('ip|a@test')).resolves.toMatchObject({ remaining: 1 });
    await expect(limiter.consume('ip|a@test')).resolves.toMatchObject({ remaining: 0 });
  });

  it('refuses the attempt after the limit with 429 and a Retry-After', async () => {
    const { limiter } = build();
    for (let attempt = 0; attempt < options.limit; attempt += 1) {
      await limiter.consume('ip|a@test');
    }

    const error = await limiter.consume('ip|a@test').catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(RateLimitExceededError);
    expect(error).toMatchObject({ code: 'RATE_LIMITED', status: 429, retryAfterSeconds: 60 });
    // The header is the reason a client waits instead of retrying immediately.
    expect((error as RateLimitExceededError).headers).toEqual({ 'Retry-After': '60' });
  });

  it('counts attempts, so a refused attempt does not silently extend the window', async () => {
    const { limiter, redis } = build();
    for (let attempt = 0; attempt < options.limit; attempt += 1) {
      await limiter.consume('ip|a@test');
    }

    redis.now += 30_000;
    await limiter.consume('ip|a@test').catch(() => {});

    // Still the original expiry: refusing an attempt is not a second `PEXPIRE`.
    expect(await redis.pttl('rl:auth.login:ip|a@test')).toBe(30_000);
  });

  it('reports Retry-After from the real remaining TTL, rounded up', async () => {
    const { limiter, redis } = build();
    for (let attempt = 0; attempt < options.limit; attempt += 1) {
      await limiter.consume('ip|a@test');
    }

    redis.now += 59_400; // 600 ms left

    const error = (await limiter
      .consume('ip|a@test')
      .catch((caught: unknown) => caught)) as RateLimitExceededError;

    // Rounding up and never to 0: "retry in 0s" invites an immediate retry that
    // would be refused again.
    expect(error.retryAfterSeconds).toBe(1);
  });

  it('lets the client back in once the window has passed', async () => {
    const { limiter, redis } = build();
    for (let attempt = 0; attempt < options.limit; attempt += 1) {
      await limiter.consume('ip|a@test');
    }

    redis.now += options.windowMs;

    await expect(limiter.consume('ip|a@test')).resolves.toMatchObject({ remaining: 2 });
  });

  it('keeps identifiers independent', async () => {
    const { limiter } = build();
    for (let attempt = 0; attempt < options.limit; attempt += 1) {
      await limiter.consume('203.0.113.7|a@test');
    }

    // Same address, different account: a shared IP must not lock out a colleague.
    await expect(limiter.consume('203.0.113.7|b@test')).resolves.toMatchObject({ remaining: 2 });
  });

  it('namespaces keys by limiter name so two limits never share a counter', async () => {
    const redis = new FakeRedis();
    const login = new RateLimiter(redis, { name: 'auth.login', limit: 1, windowMs: 1_000 });
    const resend = new RateLimiter(redis, { name: 'auth.resend', limit: 1, windowMs: 1_000 });

    await login.consume('ip|a@test');

    await expect(resend.consume('ip|a@test')).resolves.toMatchObject({ remaining: 0 });
    await expect(login.consume('ip|a@test')).rejects.toMatchObject({ code: 'RATE_LIMITED' });
  });

  it('fails closed with 503 when Redis is unreachable', async () => {
    const redis = new FakeRedis();
    redis.failWith = new Error('ECONNREFUSED');
    const limiter = new RateLimiter(redis, options);

    const error = await limiter.consume('ip|a@test').catch((caught: unknown) => caught);

    // Failing open would hand an attacker who can cause an outage unlimited
    // guesses, which is the one outcome this component exists to prevent.
    expect(error).toBeInstanceOf(RateLimitUnavailableError);
    expect(error).toMatchObject({ code: 'RATE_LIMIT_UNAVAILABLE', status: 503 });
    // `cause` is kept so the log can name the actual failure.
    expect((error as Error).cause).toMatchObject({ message: 'ECONNREFUSED' });
  });

  it('treats a missing expiry as a fresh window rather than refusing forever', async () => {
    const redis = new FakeRedis();
    const limiter = new RateLimiter(redis, options);
    for (let attempt = 0; attempt < options.limit; attempt += 1) {
      await limiter.consume('ip|a@test');
    }
    // Simulate a key that lost its TTL (`PEXPIRE` raced with an eviction).
    const entry = redis.strings.get('rl:auth.login:ip|a@test');
    if (!entry) throw new Error('expected a counter');
    entry.expiresAt = Infinity;

    const error = (await limiter
      .consume('ip|a@test')
      .catch((caught: unknown) => caught)) as RateLimitExceededError;

    // `PTTL` answers -1 here; the full window is the safe assumption.
    expect(error.retryAfterSeconds).toBe(Math.ceil(options.windowMs / 1000));
  });
});
