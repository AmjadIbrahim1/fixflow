import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { rolesApi } from './roles-api';

/**
 * Query keys for the role editor (P10-T1).
 *
 * The organization id is part of the key for the same reason it is on the SLA and
 * asset keys: a key without the tenant would serve one organization's roles after
 * switching to another.
 */
export const rolesKeys = {
  all: ['roles'] as const,
  list: (organizationId: string) => ['roles', organizationId, 'list'] as const,
};

export function useRoles(organizationId: string | undefined) {
  return useQuery({
    queryKey: rolesKeys.list(organizationId ?? 'none'),
    enabled: organizationId !== undefined,
    queryFn: () => rolesApi.list(organizationId as string),
  });
}

/**
 * Role writes.
 *
 * Every one invalidates the whole `roles` tree: the list carries each role's
 * matrix and holder count, so a rename, a re-grant, a disable and a duplicate all
 * change the same response. The server applies a matrix edit to the holder's next
 * request on its own — this cache is only the screen.
 */
export function useRoleMutations(organizationId: string | undefined) {
  const queryClient = useQueryClient();
  const org = organizationId as string;
  const invalidate = () => queryClient.invalidateQueries({ queryKey: rolesKeys.all });

  const createRole = useMutation({
    mutationFn: (input: Parameters<typeof rolesApi.create>[1]) => rolesApi.create(org, input),
    onSuccess: invalidate,
  });

  const updateRole = useMutation({
    mutationFn: (variables: { roleId: string; input: Parameters<typeof rolesApi.update>[2] }) =>
      rolesApi.update(org, variables.roleId, variables.input),
    onSuccess: invalidate,
  });

  const duplicateRole = useMutation({
    mutationFn: (variables: { roleId: string; name?: string }) =>
      rolesApi.duplicate(
        org,
        variables.roleId,
        variables.name === undefined ? {} : { name: variables.name },
      ),
    onSuccess: invalidate,
  });

  return { createRole, updateRole, duplicateRole };
}
