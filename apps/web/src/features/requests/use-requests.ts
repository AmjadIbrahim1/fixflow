import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { requestsApi, type RequestListQuery } from './requests-api';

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

  return { createRequest, addComment, cancelRequest, reopenRequest, attachImage };
}
