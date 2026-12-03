import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { membersApi } from './members-api';

/**
 * Query keys for the roster (P10-T2).
 *
 * The organization id is part of every key for the same reason as the role and
 * SLA keys: a key without the tenant would serve one organization's people after
 * switching to another.
 */
export const membersKeys = {
  all: ['members'] as const,
  roster: (organizationId: string) => ['members', organizationId, 'roster'] as const,
  roleOptions: (organizationId: string) => ['members', organizationId, 'role-options'] as const,
  invitations: (organizationId: string) => ['members', organizationId, 'invitations'] as const,
};

export function useMembers(organizationId: string | undefined) {
  return useQuery({
    queryKey: membersKeys.roster(organizationId ?? 'none'),
    enabled: organizationId !== undefined,
    queryFn: () => membersApi.list(organizationId as string),
  });
}

export function useRoleOptions(organizationId: string | undefined) {
  return useQuery({
    queryKey: membersKeys.roleOptions(organizationId ?? 'none'),
    enabled: organizationId !== undefined,
    queryFn: () => membersApi.roleOptions(organizationId as string),
  });
}

export function useInvitations(organizationId: string | undefined) {
  return useQuery({
    queryKey: membersKeys.invitations(organizationId ?? 'none'),
    enabled: organizationId !== undefined,
    queryFn: () => membersApi.invitations(organizationId as string),
  });
}

/**
 * Roster writes.
 *
 * The whole `members` tree is invalidated, because every one of these mutations
 * changes the roster *and* the invitation list (approving spends no invitation,
 * but removing a member changes how many holders a role has).
 */
export function useMemberMutations(organizationId: string | undefined) {
  const queryClient = useQueryClient();
  const org = organizationId as string;
  const invalidate = () => queryClient.invalidateQueries({ queryKey: membersKeys.all });

  const invite = useMutation({
    mutationFn: (input: Parameters<typeof membersApi.invite>[1]) => membersApi.invite(org, input),
    onSuccess: invalidate,
  });

  const resend = useMutation({
    mutationFn: (invitationId: string) => membersApi.resend(org, invitationId),
    onSuccess: invalidate,
  });

  const revoke = useMutation({
    mutationFn: (invitationId: string) => membersApi.revoke(org, invitationId),
    onSuccess: invalidate,
  });

  const approve = useMutation({
    mutationFn: (variables: { membershipId: string; roleId?: string }) =>
      membersApi.approve(org, variables.membershipId, variables.roleId),
    onSuccess: invalidate,
  });

  const reject = useMutation({
    mutationFn: (membershipId: string) => membersApi.reject(org, membershipId),
    onSuccess: invalidate,
  });

  const replaceRoles = useMutation({
    mutationFn: (variables: { membershipId: string; roleIds: string[] }) =>
      membersApi.replaceRoles(org, variables.membershipId, variables.roleIds),
    onSuccess: invalidate,
  });

  const suspend = useMutation({
    mutationFn: (membershipId: string) => membersApi.suspend(org, membershipId),
    onSuccess: invalidate,
  });

  const reactivate = useMutation({
    mutationFn: (membershipId: string) => membersApi.reactivate(org, membershipId),
    onSuccess: invalidate,
  });

  const remove = useMutation({
    mutationFn: (membershipId: string) => membersApi.remove(org, membershipId),
    onSuccess: invalidate,
  });

  return { invite, resend, revoke, approve, reject, replaceRoles, suspend, reactivate, remove };
}
