import { useQuery } from '@tanstack/react-query';

import { dashboardApi } from './dashboard-api';

import { useOverdueQueue } from '@/features/sla/use-sla';

/**
 * Query keys for the dashboard (P9-T2).
 *
 * The organization id is in the key for the reason it is everywhere else: a key
 * without the tenant would serve one organization's numbers after switching to
 * another. `dashboard` is its own root because the realtime invalidation map names
 * `['dashboard']` to refetch it after a request or work-order event.
 */
export const dashboardKeys = {
  all: ['dashboard'] as const,
  metrics: (organizationId: string) => ['dashboard', organizationId, 'metrics'] as const,
};

/**
 * The server's 60-second snapshot.
 *
 * `staleTime` is 30 s and the poll is 60 s on purpose: the API caches for 60 s, so
 * asking more often than that would spend a request to receive the same instant, and
 * asking much less often would show a board that is minutes behind while a dispatcher
 * watches it. The two together mean a numbers card is never more than one window old.
 */
export function useDashboardMetrics(organizationId: string | undefined) {
  return useQuery({
    queryKey: dashboardKeys.metrics(organizationId ?? 'none'),
    enabled: organizationId !== undefined,
    queryFn: () => dashboardApi.get(organizationId as string),
    staleTime: 30_000,
    refetchInterval: 60_000,
  });
}

/**
 * The overdue table's rows.
 *
 * Reuses the SLA queue's hook rather than a second copy of the request: the rows, the
 * ordering and the batch/late semantics are the queue's, and the dashboard is showing
 * the same list in a shorter form. It deliberately has no `enabled` gate of its own —
 * a role that may read the dashboard but not the whole queue gets a 403 here, which
 * the table renders as "not available to your role" while the counts still show.
 */
export function useDashboardOverdue(organizationId: string | undefined) {
  const queue = useOverdueQueue(organizationId);
  return {
    rows: queue.data?.data ?? [],
    isPending: queue.isPending,
    isError: queue.isError,
    error: queue.error,
    refetch: queue.refetch,
  };
}
