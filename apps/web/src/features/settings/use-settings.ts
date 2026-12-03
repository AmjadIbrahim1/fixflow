import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { settingsApi } from './settings-api';

import { authKeys } from '@/features/auth/use-session';

/**
 * Query keys for the organization settings (P10-T3).
 *
 * The organization id is part of the key for the same reason it is on the role,
 * roster and SLA keys: a key without the tenant would serve one organization's
 * configuration after switching to another.
 */
export const settingsKeys = {
  all: ['settings'] as const,
  organization: (organizationId: string) => ['settings', organizationId, 'organization'] as const,
};

export function useOrganizationSettings(organizationId: string | undefined) {
  return useQuery({
    queryKey: settingsKeys.organization(organizationId ?? 'none'),
    enabled: organizationId !== undefined,
    queryFn: () => settingsApi.read(organizationId as string),
  });
}

/**
 * The two writes.
 *
 * A rename changes the shell's own header, which comes from the membership
 * (`ME`), so the `auth` keys are invalidated as well: without it the sidebar keeps
 * the old name until the next reload, and the screen would look like it saved
 * nothing.
 */
export function useOrganizationSettingsMutations(organizationId: string | undefined) {
  const queryClient = useQueryClient();
  const org = organizationId as string;

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: settingsKeys.all });
    void queryClient.invalidateQueries({ queryKey: authKeys.membership });
  };

  const update = useMutation({
    mutationFn: (input: Parameters<typeof settingsApi.update>[1]) => settingsApi.update(org, input),
    onSuccess: invalidate,
  });

  const remove = useMutation({
    mutationFn: () => settingsApi.remove(org),
    // Nothing cached belongs to a tenant that no longer exists.
    onSuccess: () => queryClient.clear(),
  });

  return { update, remove };
}
