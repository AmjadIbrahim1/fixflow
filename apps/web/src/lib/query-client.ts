import { MutationCache, QueryCache, QueryClient } from '@tanstack/react-query';

import { reportRequestFailure } from './sentry';

/**
 * Query client defaults.
 *
 * Retrying a 4xx is pointless — the request was wrong, and retrying just
 * multiplies the load — so retries are keyed on the error class. Server errors
 * and network blips are worth one more attempt. `staleTime` is deliberately
 * short: operational data (request status, SLA state) goes stale fast, and
 * showing a stale queue is worse than a brief spinner.
 *
 * Both caches report a server fault to telemetry (P13-T5). This is the one place
 * every failed query and mutation passes through, so it is where a 5xx anywhere
 * in the app becomes an event carrying the API's own `request_id` — the browser
 * half of an incident whose server half is already in Sentry.
 */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    queryCache: new QueryCache({
      onError: (error) => {
        reportRequestFailure(error, window.location.pathname);
      },
    }),
    mutationCache: new MutationCache({
      onError: (error) => {
        reportRequestFailure(error, window.location.pathname);
      },
    }),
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
