import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { billingApi } from './billing-api';

import type { InvoiceListQuery, UpdateInvoiceInput } from './billing-api';

/**
 * Query keys for billing (P11-T2).
 *
 * The organization id is part of every key, like the vendor and preventive
 * screens: a cached invoice from one tenant must not survive a tenant switch.
 */
export const billingKeys = {
  all: ['billing'] as const,
  list: (organizationId: string, query: InvoiceListQuery) =>
    ['billing', organizationId, 'list', query] as const,
  detail: (organizationId: string, invoiceId: string) =>
    ['billing', organizationId, 'detail', invoiceId] as const,
};

export function useInvoices(organizationId: string | undefined, query: InvoiceListQuery = {}) {
  return useQuery({
    queryKey: billingKeys.list(organizationId ?? 'none', query),
    enabled: organizationId !== undefined,
    queryFn: () => billingApi.list(organizationId as string, query),
  });
}

export function useInvoice(organizationId: string | undefined, invoiceId: string | undefined) {
  return useQuery({
    queryKey: billingKeys.detail(organizationId ?? 'none', invoiceId ?? 'none'),
    enabled: organizationId !== undefined && invoiceId !== undefined,
    queryFn: () => billingApi.detail(organizationId as string, invoiceId as string),
  });
}

/**
 * Invoice writes.
 *
 * Every success invalidates the whole billing tree: issuing changes the list's
 * status and the detail; a payment changes both the balance and the status; a
 * void changes the row and the replacement can reuse the job.
 */
export function useBillingMutations(organizationId: string | undefined) {
  const queryClient = useQueryClient();
  const org = organizationId as string;

  const invalidate = async () => {
    await queryClient.invalidateQueries({ queryKey: billingKeys.all });
    // Invoice events are written to the request timeline; the detail screen that
    // shows it should not keep an older copy.
    await queryClient.invalidateQueries({ queryKey: ['requests'] });
  };

  const createInvoice = useMutation({
    mutationFn: (input: Parameters<typeof billingApi.create>[1]) => billingApi.create(org, input),
    onSuccess: invalidate,
  });

  const updateInvoice = useMutation({
    mutationFn: (variables: { invoiceId: string; input: UpdateInvoiceInput }) =>
      billingApi.update(org, variables.invoiceId, variables.input),
    onSuccess: invalidate,
  });

  const issueInvoice = useMutation({
    mutationFn: (variables: {
      invoiceId: string;
      input: { version: number; dueAt?: string; lang?: 'ar' | 'en' };
    }) => billingApi.issue(org, variables.invoiceId, variables.input),
    onSuccess: invalidate,
  });

  const recordPayment = useMutation({
    mutationFn: (variables: {
      invoiceId: string;
      input: Parameters<typeof billingApi.recordPayment>[2];
    }) => billingApi.recordPayment(org, variables.invoiceId, variables.input),
    onSuccess: invalidate,
  });

  const voidInvoice = useMutation({
    mutationFn: (variables: { invoiceId: string; input: { version: number; reason: string } }) =>
      billingApi.void(org, variables.invoiceId, variables.input),
    onSuccess: invalidate,
  });

  return { createInvoice, updateInvoice, issueInvoice, recordPayment, voidInvoice };
}
