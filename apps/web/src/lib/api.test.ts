import { describe, expect, it, vi, beforeEach } from 'vitest';

import { ApiError, createApiClient, isApiError } from './api';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('ApiError', () => {
  it('carries the machine-readable code, status, and request id', () => {
    const error = new ApiError('VALIDATION_ERROR', 400, 'Invalid', undefined, 'req-1');

    expect(error.code).toBe('VALIDATION_ERROR');
    expect(error.status).toBe(400);
    expect(error.requestId).toBe('req-1');
    expect(error).toBeInstanceOf(Error);
  });

  it('is recognised by the guard', () => {
    expect(isApiError(new ApiError('NOT_FOUND', 404, 'gone'))).toBe(true);
    expect(isApiError(new Error('plain'))).toBe(false);
  });
});

describe('createApiClient', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('sends credentials so the session cookie travels', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({ ok: true }));
    const client = createApiClient({ baseUrl: '/api/v1' });

    await client.get('/requests');

    const [, init] = fetchMock.mock.calls[0] ?? [];
    expect(init?.credentials).toBe('include');
  });

  it('prefixes the base url and joins paths', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({}));
    const client = createApiClient({ baseUrl: '/api/v1' });

    await client.get('/requests');

    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/v1/requests');
  });

  it('serialises query parameters and skips empty ones', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({}));
    const client = createApiClient({ baseUrl: '/api/v1' });

    await client.get('/requests', {
      query: { status: 'pending', priority: undefined, q: '' },
    });

    const url = String(fetchMock.mock.calls[0]?.[0]);
    expect(url).toContain('status=pending');
    expect(url).not.toContain('priority');
    expect(url).not.toContain('q=');
  });

  it('serialises a JSON body and sets content-type', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({ id: '1' }));
    const client = createApiClient({ baseUrl: '/api/v1' });

    await client.post('/requests', { body: { title: 'Leak' } });

    const [, init] = fetchMock.mock.calls[0] ?? [];
    expect(init?.body).toBe('{"title":"Leak"}');
    const headers = init?.headers as Record<string, string>;
    expect(headers['Content-Type']).toBe('application/json');
  });

  it('normalises an error envelope into an ApiError', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse(
        {
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Invalid request',
            details: [{ path: 'email', message: 'Required' }],
            requestId: 'req-9',
          },
        },
        400,
      ),
    );
    const client = createApiClient({ baseUrl: '/api/v1' });

    await expect(client.post('/requests', { body: {} })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      status: 400,
      message: 'Invalid request',
      requestId: 'req-9',
    });
  });

  it('produces a usable ApiError when the body is not an envelope', async () => {
    // A proxy or a crash can return HTML. The client must not throw a parse
    // error that hides the real status from the caller.
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('<html>502 Bad Gateway</html>', { status: 502 }),
    );
    const client = createApiClient({ baseUrl: '/api/v1' });

    await expect(client.get('/requests')).rejects.toMatchObject({
      code: 'HTTP_502',
      status: 502,
    });
  });

  it('wraps a network failure in an ApiError', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));
    const client = createApiClient({ baseUrl: '/api/v1' });

    await expect(client.get('/requests')).rejects.toMatchObject({
      code: 'NETWORK_ERROR',
      status: 0,
    });
  });

  it('returns no body for a 204', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    const client = createApiClient({ baseUrl: '/api/v1' });

    await expect(client.delete('/requests/1')).resolves.toBeUndefined();
  });

  it('forwards the request id header when supplied', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({}));
    const client = createApiClient({ baseUrl: '/api/v1' });

    await client.get('/requests', { requestId: 'client-trace-7' });

    const headers = fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(headers['x-request-id']).toBe('client-trace-7');
  });

  it('calls the unauthorized handler exactly once on a 401', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse({ error: { code: 'SESSION_EXPIRED', message: 'Expired' } }, 401),
    );
    const onUnauthorized = vi.fn();
    const client = createApiClient({ baseUrl: '/api/v1', onUnauthorized });

    await expect(client.get('/requests')).rejects.toBeInstanceOf(ApiError);

    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    // The path travels with the signal: the handler has to tell "nobody is signed
    // in" (`/auth/me`) from "this screen lost its session".
    expect(onUnauthorized).toHaveBeenCalledWith('/requests');
  });

  it('does not fire the unauthorized handler for other errors', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse({ error: { code: 'FORBIDDEN', message: 'No' } }, 403),
    );
    const onUnauthorized = vi.fn();
    const client = createApiClient({ baseUrl: '/api/v1', onUnauthorized });

    await expect(client.get('/requests')).rejects.toBeInstanceOf(ApiError);

    expect(onUnauthorized).not.toHaveBeenCalled();
  });
});
