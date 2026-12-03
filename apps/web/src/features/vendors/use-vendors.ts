import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { vendorsApi } from './vendors-api';

import type { QuoteStatus } from './vendors-api';

/**
 * Query keys for the vendor screen (P10-T4).
 *
 * The organization id is part of every key for the same reason it is on the role
 * and SLA keys: a key without the tenant would serve one organization's vendors
 * after switching to another.
 */
export const vendorsKeys = {
  all: ['vendors'] as const,
  list: (organizationId: string) => ['vendors', organizationId, 'list'] as const,
  quotes: (organizationId: string, status: QuoteStatus | undefined) =>
    ['vendors', organizationId, 'quotes', status ?? 'all'] as const,
};

export function useVendors(organizationId: string | undefined) {
  return useQuery({
    queryKey: vendorsKeys.list(organizationId ?? 'none'),
    enabled: organizationId !== undefined,
    queryFn: () => vendorsApi.list(organizationId as string),
  });
}

/** The approval queue: only quotes waiting for a decision. */
export function usePendingQuotes(organizationId: string | undefined) {
  return useQuery({
    queryKey: vendorsKeys.quotes(organizationId ?? 'none', 'submitted'),
    enabled: organizationId !== undefined,
    queryFn: () => vendorsApi.quotes(organizationId as string, 'submitted'),
  });
}

/**
 * Vendor writes.
 *
 * Every one invalidates the whole `vendors` tree: creating, retiring or removing a
 * firm changes the list's counts, and deciding a quote changes both the queue and
 * the `quotesAwaitingDecision` badge on the vendor row.
 */
export function useVendorMutations(organizationId: string | undefined) {
  const queryClient = useQueryClient();
  const org = organizationId as string;
  const invalidate = () => queryClient.invalidateQueries({ queryKey: vendorsKeys.all });

  const createVendor = useMutation({
    mutationFn: (input: Parameters<typeof vendorsApi.create>[1]) => vendorsApi.create(org, input),
    onSuccess: invalidate,
  });

  const updateVendor = useMutation({
    mutationFn: (variables: { vendorId: string; input: Parameters<typeof vendorsApi.update>[2] }) =>
      vendorsApi.update(org, variables.vendorId, variables.input),
    onSuccess: invalidate,
  });

  const removeVendor = useMutation({
    mutationFn: (vendorId: string) => vendorsApi.remove(org, vendorId),
    onSuccess: invalidate,
  });

  const decideQuote = useMutation({
    mutationFn: (variables: Parameters<typeof vendorsApi.decide>[2] & { quoteId: string }) =>
      vendorsApi.decide(org, variables.quoteId, {
        decision: variables.decision,
        ...(variables.note === undefined ? {} : { note: variables.note }),
      }),
    onSuccess: invalidate,
  });

  return { createVendor, updateVendor, removeVendor, decideQuote };
}
