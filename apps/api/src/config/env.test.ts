import { describe, expect, it } from 'vitest';

import { loadEnv } from './env.js';

const validBase = {
  DATABASE_URL: 'postgresql://fixflow_owner:pw@127.0.0.1:5432/fixflow',
  DATABASE_URL_APP: 'postgresql://fixflow_app:pw@127.0.0.1:5432/fixflow',
  REDIS_URL: 'redis://127.0.0.1:6379',
  SESSION_SECRET: 'a'.repeat(32),
};

describe('loadEnv', () => {
  it('parses a minimal valid environment and applies defaults', () => {
    const env = loadEnv(validBase);

    expect(env.NODE_ENV).toBe('development');
    expect(env.API_PORT).toBe(4000);
    expect(env.LOG_LEVEL).toBe('info');
    expect(env.SESSION_COOKIE_NAME).toBe('ff_session');
    expect(env.SESSION_TTL_SECONDS).toBe(604_800);
    expect(env.CORS_ORIGINS).toEqual([]);
  });

  it('throws a readable error naming every missing required variable', () => {
    expect(() => loadEnv({})).toThrowError(/DATABASE_URL/);
    expect(() => loadEnv({})).toThrowError(/SESSION_SECRET/);
  });

  it('rejects a session secret shorter than 32 characters', () => {
    expect(() => loadEnv({ ...validBase, SESSION_SECRET: 'too-short' })).toThrowError(
      /SESSION_SECRET/,
    );
  });

  it('rejects an invalid DATABASE_URL scheme', () => {
    expect(() => loadEnv({ ...validBase, DATABASE_URL: 'mysql://nope' })).toThrowError(
      /DATABASE_URL/,
    );
  });

  it('rejects an invalid REDIS_URL scheme', () => {
    expect(() => loadEnv({ ...validBase, REDIS_URL: 'http://nope' })).toThrowError(/REDIS_URL/);
  });

  it('coerces numeric strings for the port and TTL', () => {
    const env = loadEnv({ ...validBase, API_PORT: '5555', SESSION_TTL_SECONDS: '60' });

    expect(env.API_PORT).toBe(5555);
    expect(env.SESSION_TTL_SECONDS).toBe(60);
  });

  it('rejects an out-of-range port', () => {
    expect(() => loadEnv({ ...validBase, API_PORT: '99999' })).toThrowError(/API_PORT/);
  });

  it('splits CORS_ORIGINS into a trimmed list', () => {
    const env = loadEnv({
      ...validBase,
      CORS_ORIGINS: 'http://a.test, http://b.test ,http://c.test',
    });

    expect(env.CORS_ORIGINS).toEqual(['http://a.test', 'http://b.test', 'http://c.test']);
  });

  it('requires a valid SENTRY_DSN when provided', () => {
    expect(() => loadEnv({ ...validBase, SENTRY_DSN: 'not-a-dsn' })).toThrowError(/SENTRY_DSN/);
  });

  it('strips unknown keys instead of failing on them', () => {
    const env = loadEnv({ ...validBase, SOMETHING_UNRELATED: 'x' });

    expect(env).not.toHaveProperty('SOMETHING_UNRELATED');
  });

  it('parses boolean-ish demo mode values', () => {
    expect(loadEnv({ ...validBase, DEMO_MODE: 'true' }).DEMO_MODE).toBe(true);
    expect(loadEnv({ ...validBase, DEMO_MODE: '1' }).DEMO_MODE).toBe(true);
    expect(loadEnv({ ...validBase, DEMO_MODE: 'false' }).DEMO_MODE).toBe(false);
  });
});
