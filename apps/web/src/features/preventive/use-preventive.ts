import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { preventiveApi } from './preventive-api';

import { requestsApi, type CategoryNode } from '@/features/requests/requests-api';

/**
 * Query keys for the preventive screen (P10-T5).
 *
 * The organization id is part of every key for the same reason it is on the
 * vendor and role keys: a key without the tenant would serve one organization's
 * schedules after switching to another.
 */
export const preventiveKeys = {
  all: ['preventive'] as const,
  list: (organizationId: string) => ['preventive', organizationId, 'list'] as const,
  detail: (organizationId: string, scheduleId: string) =>
    ['preventive', organizationId, 'detail', scheduleId] as const,
  categories: (organizationId: string) => ['preventive', organizationId, 'categories'] as const,
};

export function usePreventiveSchedules(organizationId: string | undefined) {
  return useQuery({
    queryKey: preventiveKeys.list(organizationId ?? 'none'),
    enabled: organizationId !== undefined,
    queryFn: () => preventiveApi.list(organizationId as string),
  });
}

/**
 * The category tree, for the picker.
 *
 * Read through the requests module's own call rather than a second endpoint: a
 * schedule's category is the same taxonomy a request is filed under, and a copy of
 * that endpoint here would be a copy that drifts.
 */
export function useScheduleCategories(organizationId: string | undefined) {
  return useQuery({
    queryKey: preventiveKeys.categories(organizationId ?? 'none'),
    enabled: organizationId !== undefined,
    queryFn: () => requestsApi.categories(organizationId as string),
  });
}

/** Flattens the tree into the options a `<select>` can render, in one locale. */
export function flattenCategories(
  nodes: readonly CategoryNode[],
  locale: 'ar' | 'en',
  depth = 0,
): { id: string; label: string }[] {
  return nodes.flatMap((node) => [
    {
      id: node.id,
      label: `${'— '.repeat(depth)}${locale === 'ar' ? node.nameAr : node.nameEn}`,
    },
    ...flattenCategories(node.children, locale, depth + 1),
  ]);
}

/**
 * Schedule writes.
 *
 * Every one invalidates the whole `preventive` tree: pausing changes the row, and
 * a cadence edit changes the date the list renders next to it.
 */
export function usePreventiveMutations(organizationId: string | undefined) {
  const queryClient = useQueryClient();
  const org = organizationId as string;
  const invalidate = () => queryClient.invalidateQueries({ queryKey: preventiveKeys.all });

  const createSchedule = useMutation({
    mutationFn: (input: Parameters<typeof preventiveApi.create>[1]) =>
      preventiveApi.create(org, input),
    onSuccess: invalidate,
  });

  const updateSchedule = useMutation({
    mutationFn: (variables: {
      scheduleId: string;
      input: Parameters<typeof preventiveApi.update>[2];
    }) => preventiveApi.update(org, variables.scheduleId, variables.input),
    onSuccess: invalidate,
  });

  const removeSchedule = useMutation({
    mutationFn: (scheduleId: string) => preventiveApi.remove(org, scheduleId),
    onSuccess: invalidate,
  });

  return { createSchedule, updateSchedule, removeSchedule };
}
