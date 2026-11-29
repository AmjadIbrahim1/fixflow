import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { slaApi } from './sla-api';

/**
 * Query keys for SLA data (P7-T5).
 *
 * The organization id is part of every key, for the same reason it is on the asset
 * keys: a key without the tenant would serve one organization's cached policies
 * after switching to another.
 */
export const slaKeys = {
  all: ['sla'] as const,
  policies: (organizationId: string) => ['sla', organizationId, 'policies'] as const,
  overdue: (organizationId: string) => ['sla', organizationId, 'overdue'] as const,
};

export function useSlaPolicies(organizationId: string | undefined) {
  return useQuery({
    queryKey: slaKeys.policies(organizationId ?? 'none'),
    enabled: organizationId !== undefined,
    queryFn: () => slaApi.listPolicies(organizationId as string),
  });
}

export function useOverdueQueue(organizationId: string | undefined) {
  return useQuery({
    queryKey: slaKeys.overdue(organizationId ?? 'none'),
    enabled: organizationId !== undefined,
    queryFn: () => slaApi.overdue(organizationId as string),
    /**
     * The queue is a "what needs attention now" view, and the clock is the data. A
     * poll keeps a badge from sitting on "5m left" for an hour while somebody
     * watches it — the alternative is a badge that is only correct on load.
     */
    refetchInterval: 60_000,
  });
}

/**
 * Policy writes.
 *
 * Both invalidate the whole `sla` tree, not just the policy list: activating a version
 * changes the badge on every request that has not started yet, and the overdue queue
 * is grouped by the same terms.
 */
export function useSlaMutations(organizationId: string | undefined) {
  const queryClient = useQueryClient();
  const org = organizationId as string;
  const invalidate = () => queryClient.invalidateQueries({ queryKey: slaKeys.all });

  const createPolicy = useMutation({
    mutationFn: (input: Parameters<typeof slaApi.createPolicy>[1]) =>
      slaApi.createPolicy(org, input),
    onSuccess: invalidate,
  });

  const createVersion = useMutation({
    mutationFn: (variables: {
      policyId: string;
      input: Parameters<typeof slaApi.createVersion>[2];
    }) => slaApi.createVersion(org, variables.policyId, variables.input),
    onSuccess: invalidate,
  });

  return { createPolicy, createVersion };
}
