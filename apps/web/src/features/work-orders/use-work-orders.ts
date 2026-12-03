import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { workOrdersApi } from './work-orders-api';

import type { WorkOrderListQuery, WorkOrderStatusAction } from './work-orders-api';

import { requestsApi } from '@/features/requests/requests-api';

/**
 * Query keys and hooks for work orders.
 *
 * Every key carries the organization id — the same rule as requests and
 * properties — so a cached queue cannot survive into the next session.
 */
export const workOrderKeys = {
  all: ['work-orders'] as const,
  list: (organizationId: string, query: WorkOrderListQuery) =>
    ['work-orders', organizationId, 'list', query] as const,
  mine: (organizationId: string, query: WorkOrderListQuery) =>
    ['work-orders', organizationId, 'mine', query] as const,
  detail: (organizationId: string, workOrderId: string) =>
    ['work-orders', organizationId, 'detail', workOrderId] as const,
};

export function useWorkOrders(organizationId: string | undefined, query: WorkOrderListQuery = {}) {
  return useQuery({
    queryKey: workOrderKeys.list(organizationId ?? 'none', query),
    enabled: organizationId !== undefined,
    queryFn: () => workOrdersApi.list(organizationId as string, query),
  });
}

export function useMyWorkOrders(
  organizationId: string | undefined,
  query: WorkOrderListQuery = {},
) {
  return useQuery({
    queryKey: workOrderKeys.mine(organizationId ?? 'none', query),
    enabled: organizationId !== undefined,
    queryFn: () => workOrdersApi.mine(organizationId as string, query),
  });
}

export function useWorkOrder(organizationId: string | undefined, workOrderId: string | undefined) {
  return useQuery({
    queryKey: workOrderKeys.detail(organizationId ?? 'none', workOrderId ?? 'none'),
    enabled: organizationId !== undefined && workOrderId !== undefined,
    queryFn: () => workOrdersApi.detail(organizationId as string, workOrderId as string),
  });
}

/**
 * Mutations.
 *
 * Each invalidates the whole work-order tree rather than one key: ticking a
 * checklist line changes the order's progress *and* the request's derived status,
 * and the queue shows both. The requests tree is invalidated too, for that reason.
 */
export function useWorkOrderMutations(organizationId: string | undefined) {
  const queryClient = useQueryClient();
  const org = organizationId as string;

  const invalidate = async () => {
    await queryClient.invalidateQueries({ queryKey: workOrderKeys.all });
    await queryClient.invalidateQueries({ queryKey: ['requests'] });
  };

  const setStatus = useMutation({
    mutationFn: (variables: {
      workOrderId: string;
      status: WorkOrderStatusAction;
      note?: string;
    }) =>
      workOrdersApi.setStatus(org, variables.workOrderId, {
        status: variables.status,
        ...(variables.note !== undefined ? { note: variables.note } : {}),
      }),
    onSuccess: invalidate,
  });

  const toggleTask = useMutation({
    mutationFn: (variables: { workOrderId: string; taskId: string; done: boolean }) =>
      workOrdersApi.updateTask(org, variables.workOrderId, variables.taskId, {
        done: variables.done,
      }),
    onSuccess: invalidate,
  });

  const addTask = useMutation({
    mutationFn: (variables: { workOrderId: string; label: string }) =>
      workOrdersApi.addTask(org, variables.workOrderId, variables.label),
    onSuccess: invalidate,
  });

  const addLog = useMutation({
    mutationFn: (variables: { workOrderId: string; minutes: number; note?: string }) =>
      workOrdersApi.addLog(org, variables.workOrderId, {
        minutes: variables.minutes,
        ...(variables.note !== undefined && variables.note !== '' ? { note: variables.note } : {}),
      }),
    onSuccess: invalidate,
  });

  /**
   * Evidence goes through the request's attachment flow.
   *
   * A work order has no attachment table of its own: the photo is evidence of the
   * *report*, and the request gallery is where a manager and the requester look
   * for it. Reusing presign → PUT → attach means the same magic-byte check and the
   * same 5 MB cap apply as for a resident's photo.
   */
  const attachPhoto = useMutation({
    mutationFn: async (variables: { requestId: string; file: File }) => {
      const presigned = await requestsApi.presignUpload(org, {
        fileName: variables.file.name,
        contentType: variables.file.type,
        byteSize: variables.file.size,
      });
      await requestsApi.uploadBytes(presigned.uploadUrl, variables.file);
      return requestsApi.attach(org, variables.requestId, presigned.uploadId);
    },
    onSuccess: invalidate,
  });

  return { setStatus, toggleTask, addTask, addLog, attachPhoto };
}
