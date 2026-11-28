import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import {
  requestsApi,
  type RequestListQuery,
  type RequestListResponse,
  type RequestStatusTarget,
} from './requests-api';

/**
 * Query keys and hooks for requests.
 *
 * Every key carries the organization id, for the reason the property hooks do: a
 * key without it serves one tenant's cached queue to the next person who signs in.
 */
export const requestKeys = {
  all: ['requests'] as const,
  list: (organizationId: string, query: RequestListQuery) =>
    ['requests', organizationId, 'list', query] as const,
  detail: (organizationId: string, requestId: string) =>
    ['requests', organizationId, 'detail', requestId] as const,
  comments: (organizationId: string, requestId: string) =>
    ['requests', organizationId, 'comments', requestId] as const,
  activity: (organizationId: string, requestId: string) =>
    ['requests', organizationId, 'activity', requestId] as const,
};

export function useRequests(organizationId: string | undefined, query: RequestListQuery) {
  return useQuery({
    queryKey: requestKeys.list(organizationId ?? 'none', query),
    enabled: organizationId !== undefined,
    queryFn: () => requestsApi.list(organizationId as string, query),
  });
}

export function useRequest(organizationId: string | undefined, requestId: string | undefined) {
  return useQuery({
    queryKey: requestKeys.detail(organizationId ?? 'none', requestId ?? 'none'),
    enabled: organizationId !== undefined && requestId !== undefined,
    queryFn: () => requestsApi.detail(organizationId as string, requestId as string),
  });
}

export function useComments(organizationId: string | undefined, requestId: string | undefined) {
  return useQuery({
    queryKey: requestKeys.comments(organizationId ?? 'none', requestId ?? 'none'),
    enabled: organizationId !== undefined && requestId !== undefined,
    queryFn: () => requestsApi.comments(organizationId as string, requestId as string),
  });
}

export function useActivity(organizationId: string | undefined, requestId: string | undefined) {
  return useQuery({
    queryKey: requestKeys.activity(organizationId ?? 'none', requestId ?? 'none'),
    enabled: organizationId !== undefined && requestId !== undefined,
    queryFn: () => requestsApi.activity(organizationId as string, requestId as string),
  });
}

/**
 * Mutations.
 *
 * Each invalidates the request tree rather than one key: a new comment changes the
 * timeline too, and cancelling changes both the row and every list that shows it.
 */
export function useRequestMutations(organizationId: string | undefined) {
  const queryClient = useQueryClient();
  const org = organizationId as string;
  const invalidate = () => queryClient.invalidateQueries({ queryKey: requestKeys.all });

  /**
   * The board's move (P6-T6).
   *
   * Applied to the cache **before** the server answers, because a card that waits
   * for a round trip before moving feels broken under the hand. A refusal rolls
   * every list back to the snapshot taken here — a half-reverted board would be
   * worse than one that never moved — and the caller reports why.
   */
  const moveRequest = useMutation({
    mutationFn: (variables: { requestId: string; status: RequestStatusTarget; version: number }) =>
      requestsApi.setStatus(org, variables.requestId, {
        status: variables.status,
        version: variables.version,
      }),
    onMutate: async (variables) => {
      await queryClient.cancelQueries({ queryKey: requestKeys.all });

      const previous = queryClient.getQueriesData<RequestListResponse>({
        queryKey: ['requests', org, 'list'],
      });

      queryClient.setQueriesData<RequestListResponse>(
        { queryKey: ['requests', org, 'list'] },
        (data) =>
          data === undefined
            ? data
            : {
                ...data,
                data: data.data.map((row) =>
                  row.id === variables.requestId ? { ...row, status: variables.status } : row,
                ),
              },
      );

      return { previous };
    },
    onError: (_error, _variables, context) => {
      for (const [key, data] of context?.previous ?? []) {
        queryClient.setQueryData(key, data);
      }
    },
    // Deliberately not `onSettled: invalidate`. Returning the invalidation promise
    // makes the mutation wait for a refetch before its caller's `onError` runs, so a
    // slow network would delay the message explaining why the card moved back.
    onSettled: () => {
      void invalidate();
    },
  });

  const createRequest = useMutation({
    mutationFn: (input: Parameters<typeof requestsApi.create>[1]) => requestsApi.create(org, input),
    onSuccess: invalidate,
  });

  const addComment = useMutation({
    mutationFn: (variables: {
      requestId: string;
      body: string;
      visibility?: 'public' | 'internal';
    }) =>
      requestsApi.addComment(org, variables.requestId, {
        body: variables.body,
        ...(variables.visibility !== undefined ? { visibility: variables.visibility } : {}),
      }),
    onSuccess: invalidate,
  });

  const cancelRequest = useMutation({
    mutationFn: (variables: { requestId: string; reason: string }) =>
      requestsApi.cancel(org, variables.requestId, variables.reason),
    onSuccess: invalidate,
  });

  const reopenRequest = useMutation({
    mutationFn: (variables: { requestId: string; reason: string }) =>
      requestsApi.reopen(org, variables.requestId, variables.reason),
    onSuccess: invalidate,
  });

  const attachImage = useMutation({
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

  return { createRequest, addComment, cancelRequest, reopenRequest, attachImage, moveRequest };
}
