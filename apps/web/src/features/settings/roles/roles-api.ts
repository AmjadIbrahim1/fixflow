import { api } from '@/lib/http';

/**
 * Roles and their permission matrix (P10-T1).
 *
 * Shapes mirror `packages/contracts` by hand for the same reason every other API
 * module here does: importing the package would ship Zod validators to the browser
 * to describe data the server already validated.
 *
 * `catalog` is the reason the list response is not just an array: the editor must
 * be able to offer a permission no role holds yet, and deriving that list from the
 * roles would make the first grant of any capability impossible.
 */

export type PermissionEffect = 'allow' | 'deny';

/** What a row of the matrix is set to. `inherit` is "say nothing", not a column. */
export type PermissionPosition = PermissionEffect | 'inherit';

export interface RoleGrant {
  permission: string;
  effect: PermissionEffect;
}

export interface RoleRow {
  id: string;
  name: string;
  description: string | null;
  /** One of the six shipped roles: read-only, duplicable, never renamed. */
  isSystem: boolean;
  systemKey: string | null;
  isDisabled: boolean;
  /** How many members hold it — what a disable warning is about. */
  memberCount: number;
  grants: RoleGrant[];
  updatedAt: string;
}

export interface RoleListResponse {
  data: RoleRow[];
  catalog: string[];
}

export interface CreateRoleInput {
  name: string;
  description?: string | null;
  grants: RoleGrant[];
}

export interface UpdateRoleInput {
  name?: string;
  description?: string | null;
  grants?: RoleGrant[];
  isDisabled?: boolean;
}

export const rolesApi = {
  list: (organizationId: string) =>
    api.get<RoleListResponse>(`/organizations/${organizationId}/roles`),

  create: (organizationId: string, input: CreateRoleInput) =>
    api.post<{ role: RoleRow }>(`/organizations/${organizationId}/roles`, { body: input }),

  /**
   * Replaces the matrix with the one on screen.
   *
   * A `PATCH` that carries `grants` replaces them rather than merging: the editor
   * saves what an administrator arranged, and a merge could not express "this
   * permission is no longer granted".
   */
  update: (organizationId: string, roleId: string, input: UpdateRoleInput) =>
    api.patch<{ role: RoleRow }>(`/organizations/${organizationId}/roles/${roleId}`, {
      body: input,
    }),

  /** Copies any role — including a shipped one — into an editable tenant role. */
  duplicate: (organizationId: string, roleId: string, input: { name?: string }) =>
    api.post<{ role: RoleRow }>(`/organizations/${organizationId}/roles/${roleId}/duplicate`, {
      body: input,
    }),
};
