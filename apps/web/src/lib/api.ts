/** Shape of an API failure, matching the server's single error envelope. */
export interface ApiErrorPayload {
  code: string;
  message: string;
  details?: Array<{ path: string; message: string }>;
  requestId?: string;
}

/**
 * Every failed request becomes this type.
 *
 * Callers branch on `code`, never on prose: messages are translated for display
 * and may be reworded, while the code is a stable contract.
 */
export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details?: ApiErrorPayload['details'];
  readonly requestId?: string;

  constructor(
    code: string,
    status: number,
    message: string,
    details?: ApiErrorPayload['details'],
    requestId?: string,
  ) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    if (details !== undefined) this.details = details;
    if (requestId !== undefined) this.requestId = requestId;
  }
}

export function isApiError(value: unknown): value is ApiError {
  return value instanceof ApiError;
}

export type QueryValue = string | number | boolean | null | undefined;

export interface RequestOptions {
  query?: Record<string, QueryValue | QueryValue[]>;
  body?: unknown;
  signal?: AbortSignal;
  /** Correlates this call with server logs. */
  requestId?: string;
  headers?: Record<string, string>;
}

export interface ApiClientOptions {
  /** Prefix for every path, e.g. `/api/v1`. */
  baseUrl: string;
  /**
   * Called on every 401 with the path that produced it.
   *
   * The path is part of the contract: `/auth/me` answering 401 is the normal
   * "nobody is signed in" answer, while any other path answering 401 means the
   * session ended under a signed-in screen and the app has to leave it.
   */
  onUnauthorized?: (path: string) => void;
}

export interface ApiClient {
  get: <T>(path: string, options?: RequestOptions) => Promise<T>;
  post: <T>(path: string, options?: RequestOptions) => Promise<T>;
  patch: <T>(path: string, options?: RequestOptions) => Promise<T>;
  put: <T>(path: string, options?: RequestOptions) => Promise<T>;
  delete: <T>(path: string, options?: RequestOptions) => Promise<T>;
}

/** Builds `?a=1&b=2`, skipping null/undefined/empty and expanding arrays. */
function buildQuery(query: RequestOptions['query']): string {
  if (!query) return '';

  const params = new URLSearchParams();

  for (const [key, value] of Object.entries(query)) {
    if (value === null || value === undefined || value === '') continue;

    if (Array.isArray(value)) {
      for (const entry of value) {
        if (entry !== null && entry !== undefined && entry !== '') {
          params.append(key, String(entry));
        }
      }
      continue;
    }

    params.set(key, String(value));
  }

  const serialised = params.toString();
  return serialised ? `?${serialised}` : '';
}

/**
 * Reads an error response into an `ApiError`.
 *
 * Falls back to the bare status when the body is not the expected envelope,
 * because a proxy or a crash can return HTML and a JSON parse error thrown here
 * would hide the real status from the caller.
 */
async function toApiError(response: Response): Promise<ApiError> {
  try {
    const body = (await response.json()) as { error?: ApiErrorPayload };
    const payload = body.error;

    if (payload?.code) {
      return new ApiError(
        payload.code,
        response.status,
        payload.message ?? response.statusText,
        payload.details,
        payload.requestId,
      );
    }
  } catch {
    // Not JSON, or not our envelope: handled by the fallback below.
  }

  return new ApiError(
    `HTTP_${response.status}`,
    response.status,
    response.statusText || 'Request failed',
  );
}

/**
 * Creates the HTTP client.
 *
 * `credentials: 'include'` is not optional here: authentication is an HttpOnly
 * session cookie, so without it every authenticated request would be anonymous.
 * The app talks to `/api` on its own origin (dev proxy, production rewrite), so
 * the cookie stays first-party and is not subject to third-party blocking.
 */
export function createApiClient(options: ApiClientOptions): ApiClient {
  const { baseUrl, onUnauthorized } = options;
  async function request<T>(
    method: string,
    path: string,
    requestOptions: RequestOptions = {},
  ): Promise<T> {
    const { query, body, signal, requestId, headers: extraHeaders } = requestOptions;

    const headers: Record<string, string> = { ...extraHeaders };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (requestId) headers['x-request-id'] = requestId;

    let response: Response;
    try {
      response = await fetch(`${baseUrl}${path}${buildQuery(query)}`, {
        method,
        credentials: 'include',
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        ...(signal ? { signal } : {}),
      });
    } catch (cause) {
      // An abort is a deliberate cancellation, not a failure to report.
      if (cause instanceof DOMException && cause.name === 'AbortError') throw cause;

      throw new ApiError('NETWORK_ERROR', 0, 'Could not reach the server');
    }

    if (response.status === 401) {
      // The path travels with the signal: a 401 from `/auth/me` is "nobody is
      // signed in", while a 401 from anything else means the session died
      // mid-session. Only the caller knows which of those it is handling.
      onUnauthorized?.(path);
    }

    if (!response.ok) {
      throw await toApiError(response);
    }

    if (response.status === 204) {
      return undefined as T;
    }

    const text = await response.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  return {
    get: (path, requestOptions) => request('GET', path, requestOptions),
    post: (path, requestOptions) => request('POST', path, requestOptions),
    patch: (path, requestOptions) => request('PATCH', path, requestOptions),
    put: (path, requestOptions) => request('PUT', path, requestOptions),
    delete: (path, requestOptions) => request('DELETE', path, requestOptions),
  };
}
