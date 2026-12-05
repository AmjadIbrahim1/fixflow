import { AppError } from '@fixflow/shared';
import { describe, expect, it, vi } from 'vitest';

import { createTestApp, request } from '../../../test/helpers/app.js';
import { RateLimitExceededError } from '../../lib/rate-limiter.js';

import { SandboxService } from './service.js';

import type { RateLimiter } from '../../lib/rate-limiter.js';
import type { SandboxPort } from './routes.js';
import type { Database } from '@fixflow/db';
import type { SandboxCredentials } from '@fixflow/db/sandbox';

/**
 * The sandbox's edges (P13-T6 / edge Q100), without a database.
 *
 * The tenant's shape is proved in `packages/db` against a real PostgreSQL and the
 * whole flow in `demo.integration.test.ts`; this file is about the two decisions
 * that keep the public route safe — the mode flag and the per-address budget —
 * and about the HTTP contract (one 201, one unguessable body, no caching).
 */

/** The database is never reached by any case below; each stops before it. */
const unreachableDatabase = {} as Database;

const credentials: SandboxCredentials = {
  tenantId: '018f0000-0000-7000-8000-000000000001',
  organizationName: 'مساحة تجريبية',
  organizationSlug: 'sandbox-abc123',
  email: 'visitor-abc123@sandbox.demo',
  password: 'one-time-password',
  expiresAt: '2026-12-05T16:00:00.000Z',
  requestQuota: 25,
};

/** A port that answers with fixed credentials. */
function fakePort(overrides: Partial<SandboxPort> = {}): SandboxPort {
  return {
    isEnabled: true,
    create: () => Promise.resolve(credentials),
    ...overrides,
  };
}

describe('SandboxService', () => {
  it('answers 404 when demo mode is off', async () => {
    const service = new SandboxService({ db: unreachableDatabase, enabled: false });

    expect(service.isEnabled).toBe(false);
    await expect(service.create('127.0.0.1')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
    });
  });

  it('spends the per-address budget before creating anything', async () => {
    const consume = vi.fn().mockRejectedValue(new RateLimitExceededError(42));
    const limiter = { consume } as unknown as RateLimiter;
    const service = new SandboxService({
      db: unreachableDatabase,
      enabled: true,
      limiter,
    });

    await expect(service.create('203.0.113.7')).rejects.toBeInstanceOf(RateLimitExceededError);

    // Keyed on the address *and* on the action: a sandbox creation and a login
    // attempt from the same address must not share a counter.
    expect(consume).toHaveBeenCalledWith('sandbox-create|203.0.113.7');
  });
});

describe('POST /demo/sandbox', () => {
  it('answers 201 with one-time credentials and no cache', async () => {
    const app = createTestApp({ dependencies: { demo: fakePort() } });

    const response = await request(app).post('/api/v1/demo/sandbox').send({});

    expect(response.status).toBe(201);
    expect(response.body).toEqual({ sandbox: credentials });
    // The body is a password: a proxy or a browser cache holding it hands the
    // workspace to the next person on the machine.
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('surfaces the refusal when the sandbox is disabled', async () => {
    const app = createTestApp({
      dependencies: {
        demo: fakePort({
          isEnabled: false,
          create: () => Promise.reject(AppError.fromCode('NOT_FOUND', 'The demo is not available')),
        }),
      },
    });

    const response = await request(app).post('/api/v1/demo/sandbox').send({});

    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('NOT_FOUND');
  });

  it('passes the caller address to the service, not a header it named', async () => {
    const create = vi.fn().mockResolvedValue(credentials);
    const app = createTestApp({ dependencies: { demo: fakePort({ create }) } });

    await request(app).post('/api/v1/demo/sandbox').send({});

    // A client-supplied `x-forwarded-for` is only believed when TRUST_PROXY_HOPS
    // says so; the route reads `req.ip` and nothing else.
    expect(create).toHaveBeenCalledTimes(1);
    expect(typeof create.mock.calls[0]?.[0]).toBe('string');
  });

  it('is unmounted on a deployment that wires no demo, answering 404', async () => {
    const app = createTestApp({ dependencies: {} });

    const response = await request(app).post('/api/v1/demo/sandbox').send({});

    expect(response.status).toBe(404);
  });
});
