import { describe, expect, it } from 'vitest';

import { ApiError } from './api';
import { createQueryClient } from './query-client';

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
});
