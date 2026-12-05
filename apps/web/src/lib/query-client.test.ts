import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from './api';
import { createQueryClient } from './query-client';

// The client reports server faults through the telemetry seam (P13-T5); the
// assertion here is the wiring, not what Sentry does with the event.
const reportRequestFailure = vi.hoisted(() => vi.fn());

vi.mock('./sentry', () => ({ reportRequestFailure }));

beforeEach(() => {
  reportRequestFailure.mockClear();
});

describe('createQueryClient', () => {
  it('does not retry a 4xx query', () => {
    const client = createQueryClient();
    const retry = client.getDefaultOptions().queries?.retry;

    expect(typeof retry).toBe('function');
    if (typeof retry !== 'function') throw new Error('retry must be a function');

    expect(retry(0, new ApiError('VALIDATION_ERROR', 400, 'bad'))).toBe(false);
    expect(retry(0, new ApiError('FORBIDDEN', 403, 'no'))).toBe(false);
    expect(retry(0, new ApiError('NOT_FOUND', 404, 'gone'))).toBe(false);
  });

  it('retries a 5xx query once', () => {
    const client = createQueryClient();
    const retry = client.getDefaultOptions().queries?.retry;
    if (typeof retry !== 'function') throw new Error('retry must be a function');

    expect(retry(0, new ApiError('INTERNAL_ERROR', 500, 'boom'))).toBe(true);
    expect(retry(1, new ApiError('INTERNAL_ERROR', 500, 'boom'))).toBe(false);
  });

  it('retries a network failure once', () => {
    const client = createQueryClient();
    const retry = client.getDefaultOptions().queries?.retry;
    if (typeof retry !== 'function') throw new Error('retry must be a function');

    expect(retry(0, new ApiError('NETWORK_ERROR', 0, 'offline'))).toBe(true);
    expect(retry(1, new ApiError('NETWORK_ERROR', 0, 'offline'))).toBe(false);
  });

  it('never retries a mutation', () => {
    // A retried create can double-submit a request; the user decides instead.
    const client = createQueryClient();

    expect(client.getDefaultOptions().mutations?.retry).toBe(false);
  });

  it('reports a failed query through the telemetry seam', async () => {
    const client = createQueryClient();
    const failure = new ApiError('INTERNAL_ERROR', 500, 'boom', undefined, 'req-3');

    await expect(
      client.fetchQuery({
        queryKey: ['requests'],
        queryFn: () => Promise.reject(failure),
        retry: false,
      }),
    ).rejects.toBe(failure);

    expect(reportRequestFailure).toHaveBeenCalledWith(failure, expect.any(String));
  });

  it('reports a failed mutation too', async () => {
    const client = createQueryClient();
    const failure = new ApiError('INTERNAL_ERROR', 500, 'boom');

    await expect(
      client
        .getMutationCache()
        .build(client, { mutationFn: () => Promise.reject(failure) })
        .execute(undefined),
    ).rejects.toBe(failure);

    expect(reportRequestFailure).toHaveBeenCalledWith(failure, expect.any(String));
  });

  it('stays quiet when a query succeeds', async () => {
    const client = createQueryClient();

    await client.fetchQuery({ queryKey: ['ok'], queryFn: () => Promise.resolve('fine') });

    expect(reportRequestFailure).not.toHaveBeenCalled();
  });
});
