import { QueryClient } from '@tanstack/react-query';

import { createApiClient } from './api';

/**
 * The app's single API client.
 *
 * `onUnauthorized` is registered by the session store at bootstrap rather than
 * imported here: this module must not depend on React state, and a circular
 * import between the client and the store would be easy to create and hard to
 * diagnose.
 */
let unauthorizedHandler: (() => void) | undefined;

export function registerUnauthorizedHandler(handler: () => void): void {
  unauthorizedHandler = handler;
}

export const api = createApiClient({
  // Same-origin path: the dev server proxies it and production rewrites it, so
  // the session cookie is always first-party.
  baseUrl: '/api/v1',
  onUnauthorized: () => {
    unauthorizedHandler?.();
  },
});

/**
 * Query client defaults.
 *
 * Retrying a 4xx is pointless — the request was wrong, and retrying just
 * multiplies the load — so retries are keyed on the error class. Server errors
 * and network blips are worth one more attempt. `staleTime` is deliberately
 * short: operational data (request status, SLA state) goes stale fast, and
 * showing a stale queue is worse than a brief spinner.
 */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        gcTime: 5 * 60_000,
        refetchOnWindowFocus: true,
        retry: (failureCount, error) => {
          const status = (error as { status?: number }).status;
          if (typeof status === 'number' && status >= 400 && status < 500) return false;
          return failureCount < 1;
        },
      },
      mutations: {
        // A retried mutation can double-create a record. Retries belong in the
        // form, where the user decides.
        retry: false,
      },
    },
  });
}
