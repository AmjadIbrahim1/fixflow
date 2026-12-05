import { describe, expect, it } from 'vitest';

import { loadEnv } from './env.js';

const validBase = {
  DATABASE_URL: 'postgresql://fixflow_owner:pw@127.0.0.1:5432/fixflow',
  DATABASE_URL_APP: 'postgresql://fixflow_app:pw@127.0.0.1:5432/fixflow',
  REDIS_URL: 'redis://127.0.0.1:6379',
  SESSION_SECRET: 'a'.repeat(32),
};

/**
 * Configuration that must fail closed (security audit, 2026-11-29).
 *
 * These cases exist because the defaults were safe-looking and wrong: a published
 * session secret passed a length check, and a proxy setting that trusted any header
 * let a client reset its own rate-limit bucket.
 */
describe('security-sensitive configuration', () => {
  it('refuses the session secret shipped in .env.example', () => {
    // 35 characters, so the old `min(32)` accepted it — and every deployment that
    // copied the template signed cookies with a value published in the repository.
    expect(() =>
      loadEnv({ ...validBase, SESSION_SECRET: 'replace-me-with-a-long-random-value' }),
    ).toThrowError(/placeholder/i);

    expect(() =>
      loadEnv({ ...validBase, SESSION_SECRET: 'REPLACE-ME-WITH-A-LONG-RANDOM-VALUE' }),
    ).toThrowError(/placeholder/i);
  });

  it('still accepts a real secret of sufficient length', () => {
    expect(loadEnv(validBase).SESSION_SECRET).toBe('a'.repeat(32));
  });

  it('trusts no reverse proxy by default', () => {
    // 0 is "believe no X-Forwarded-For". The login limiter keys on `req.ip`, so a
    // permissive default is a rate-limit bypass.
    expect(loadEnv(validBase).TRUST_PROXY_HOPS).toBe(0);
  });

  it('accepts an explicit hop count and rejects nonsense', () => {
    expect(loadEnv({ ...validBase, TRUST_PROXY_HOPS: '1' }).TRUST_PROXY_HOPS).toBe(1);
    expect(() => loadEnv({ ...validBase, TRUST_PROXY_HOPS: '-1' })).toThrowError(
      /TRUST_PROXY_HOPS/,
    );
    expect(() => loadEnv({ ...validBase, TRUST_PROXY_HOPS: '99' })).toThrowError(
      /TRUST_PROXY_HOPS/,
    );
  });

  it('accepts r2 only with the full credential set', () => {
    // `r2` used to be refused because no driver existed. Now that it exists, a
    // half-configured bucket must still fail closed: silently falling back to the
    // local disk would lose every upload on the next deploy.
    expect(() => loadEnv({ ...validBase, STORAGE_DRIVER: 'r2' })).toThrowError(/R2_ACCOUNT_ID/);

    const env = loadEnv({
      ...validBase,
      STORAGE_DRIVER: 'r2',
      R2_ACCOUNT_ID: 'account',
      R2_ACCESS_KEY_ID: 'key',
      R2_SECRET_ACCESS_KEY: 'secret',
      R2_BUCKET: 'fixflow',
    });
    expect(env.STORAGE_DRIVER).toBe('r2');
    expect(loadEnv({ ...validBase, STORAGE_DRIVER: 'local' }).STORAGE_DRIVER).toBe('local');
  });
});
