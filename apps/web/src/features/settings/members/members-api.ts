import { api } from '@/lib/http';

/**
 * Members, join requests, invitations, and role assignment (P10-T2).
 *
 * Shapes mirror `packages/contracts` by hand, like every other API module here:
 * importing the package would ship Zod validators to the browser to describe
 * data the server already validated.
 *
 * `RoleOption` is the slim projection (`GET …/roles/options`) rather than the
 * role matrix: this screen decides *who* holds which role, and the permission
 * matrix behind it stays with the role editor that requires `role.manage`.
 */

export type MemberStatus = 'pending' | 'active' | 'suspended';

export interface RoleRef {
  id: string;
  name: string;
  systemKey: string | null;
}

export interface RoleOption {
  id: string;
  name: string;
  systemKey: string | null;
  isDisabled: boolean;
}

export interface MemberRow {
  membershipId: string;
  userId: string;
  name: string;
  email: string;
  status: MemberStatus;
  joinedAt: string | null;
  roles: RoleRef[];
}

export interface InvitationRow {
  id: string;
  email: string;
  role: RoleRef;
  expiresAt: string;
  createdAt: string;
}

export const membersApi = {
  list: (organizationId: string) =>
    api.get<{ members: MemberRow[] }>(`/organizations/${organizationId}/members`),

  roleOptions: (organizationId: string) =>
    api.get<{ data: RoleOption[] }>(`/organizations/${organizationId}/roles/options`),

  invitations: (organizationId: string) =>
    api.get<{ data: InvitationRow[] }>(`/organizations/${organizationId}/invitations`),

  invite: (organizationId: string, input: { email: string; roleId?: string }) =>
    api.post<{ invitation: InvitationRow }>(`/organizations/${organizationId}/invitations`, {
      body: input,
    }),

  resend: (organizationId: string, invitationId: string) =>
    api.post<{ invitation: InvitationRow }>(
      `/organizations/${organizationId}/invitations/${invitationId}/resend`,
      { body: {} },
    ),

  revoke: (organizationId: string, invitationId: string) =>
    api.delete<void>(`/organizations/${organizationId}/invitations/${invitationId}`),

  approve: (organizationId: string, membershipId: string, roleId?: string) =>
    api.post<{ status: MemberStatus }>(
      `/organizations/${organizationId}/members/${membershipId}/approve`,
      { body: roleId === undefined ? {} : { roleId } },
    ),

  reject: (organizationId: string, membershipId: string) =>
    api.post<{ status: MemberStatus }>(
      `/organizations/${organizationId}/members/${membershipId}/reject`,
      { body: {} },
    ),

  replaceRoles: (organizationId: string, membershipId: string, roleIds: string[]) =>
    api.put<{ roles: RoleRef[] }>(
      `/organizations/${organizationId}/members/${membershipId}/roles`,
      { body: { roleIds } },
    ),

  suspend: (organizationId: string, membershipId: string) =>
    api.post<{ status: MemberStatus }>(
      `/organizations/${organizationId}/members/${membershipId}/suspend`,
      { body: {} },
    ),

  reactivate: (organizationId: string, membershipId: string) =>
    api.post<{ status: MemberStatus }>(
      `/organizations/${organizationId}/members/${membershipId}/reactivate`,
      { body: {} },
    ),

  remove: (organizationId: string, membershipId: string) =>
    api.delete<void>(`/organizations/${organizationId}/members/${membershipId}`),
};
