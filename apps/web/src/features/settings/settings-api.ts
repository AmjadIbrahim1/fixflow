import { api } from '@/lib/http';

/**
 * Organization settings and deletion (P10-T3).
 *
 * Shapes mirror `packages/contracts` by hand, like every other API module here:
 * importing the package would ship Zod validators to the browser to describe data
 * the server already validated.
 *
 * The response is flat on purpose — identity and preferences arrive together.
 * The screen edits them in one form, and an operator should not have to know which
 * field is a column and which lives in the `settings` jsonb.
 */

export type OrganizationLocale = 'ar' | 'en';

export interface OrganizationSettingsRow {
  id: string;
  name: string;
  slug: string;
  /** IANA zone; every SLA deadline is computed in it. */
  timezone: string;
  defaultLocale: OrganizationLocale;
  joinApprovalRequired: boolean;
  autoAssignWorkOrders: boolean;
  maxOpenWorkOrdersPerTechnician: number;
}

/** A patch: only the fields present are changed. */
export type OrganizationSettingsInput = Partial<
  Pick<
    OrganizationSettingsRow,
    | 'name'
    | 'slug'
    | 'timezone'
    | 'defaultLocale'
    | 'joinApprovalRequired'
    | 'autoAssignWorkOrders'
    | 'maxOpenWorkOrdersPerTechnician'
  >
>;

export interface DeleteOrganizationResult {
  deletedAt: string;
  /** The day the purge job removes the tenant's rows and stored objects. */
  purgeAfter: string;
}

export const settingsApi = {
  read: (organizationId: string) =>
    api.get<OrganizationSettingsRow>(`/organizations/${organizationId}/settings`),

  update: (organizationId: string, input: OrganizationSettingsInput) =>
    api.patch<OrganizationSettingsRow>(`/organizations/${organizationId}/settings`, {
      body: input,
    }),

  /**
   * Deletes the organization. Access ends immediately and every member is signed
   * out, including the caller — the response is the last thing this session sees.
   */
  remove: (organizationId: string) =>
    api.delete<DeleteOrganizationResult>(`/organizations/${organizationId}`),
};
