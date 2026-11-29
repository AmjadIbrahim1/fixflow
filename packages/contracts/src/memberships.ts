import { z } from 'zod';

import { organizationSummarySchema } from './organizations.js';

/**
 * Membership: the row that answers "which organization is this user in, and
 * what may they do there?" (P3-T8).
 *
 * `pending` is a first-class state, not an absence: an open registration creates
 * a request to join, and until a manager approves it the person can sign in, see
 * a pending screen, and do nothing else. That is why the status is returned to
 * the client rather than hidden behind a 403.
 */

export const membershipStatusSchema = z.enum(['pending', 'active', 'suspended']);

export const roleSummarySchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  /** Stable key for the six shipped roles; null for tenant-created ones. */
  systemKey: z.string().nullable(),
});

export const myMembershipSchema = z.object({
  membershipId: z.string().uuid(),
  status: membershipStatusSchema,
  organization: organizationSummarySchema,
  roles: z.array(roleSummarySchema),
  joinedAt: z.string().datetime().nullable(),
});

export const memberSummarySchema = z.object({
  membershipId: z.string().uuid(),
  userId: z.string().uuid(),
  name: z.string(),
  email: z.string(),
  status: membershipStatusSchema,
  joinedAt: z.string().datetime().nullable(),
  roles: z.array(roleSummarySchema),
});

/** The roster a manager sees. Ordered newest first, so requests surface on top. */
export const memberListResponseSchema = z.object({
  members: z.array(memberSummarySchema),
});

/** `data: null` when the user belongs to nothing yet — a normal first-run state. */
export const myMembershipResponseSchema = z.object({
  data: myMembershipSchema.nullable(),
});

export const joinRequestSchema = z
  .object({
    /**
     * The tenant is chosen by id from the public directory. It is **not** a
     * tenant context: the request creates one pending row for the caller in that
     * organization and reads nothing else from it.
     */
    organizationId: z.string().uuid(),
  })
  .strict();

/**
 * Approving picks a role. Omitting it means "the resident role", which is the
 * conservative default: the narrowest of the six shipped roles, holding no
 * permissions until an admin grants some.
 */
export const approveMemberRequestSchema = z
  .object({
    roleId: z.string().uuid().optional(),
  })
  .strict();

export const membershipActionResponseSchema = z.object({
  status: membershipStatusSchema,
});

/**
 * Switching the active organization. In the MVP a user has at most one active
 * membership (rule R1), so this endpoint exists to say so explicitly instead of
 * letting a client believe it switched something (edgeCases Q18).
 *
 * The field is `organizationId`, not `tenantId`, and that is load-bearing rather
 * than cosmetic. Global Constraint 4 is enforced by a router-wide middleware that
 * refuses any request whose body or query carries `tenantId` / `tenant_id`
 * (`400 TENANT_IN_BODY`) — it is mounted before every module, so it cannot tell
 * "a client choosing a tenant" from "the one route whose job is to name one".
 * Spelling the field the way `joinRequestSchema` already does keeps that guard
 * absolute instead of carving an exception into it: the tenant still reaches this
 * call as an *intent to activate*, and the server still resolves the authority
 * from the membership row.
 */
export const switchTenantRequestSchema = z
  .object({
    organizationId: z.string().uuid(),
  })
  .strict();

export const switchTenantResponseSchema = z.object({
  activeTenantId: z.string().uuid(),
});

export type MembershipStatus = z.infer<typeof membershipStatusSchema>;
export type RoleSummary = z.infer<typeof roleSummarySchema>;
export type MemberSummary = z.infer<typeof memberSummarySchema>;
export type MemberListResponse = z.infer<typeof memberListResponseSchema>;
export type MyMembership = z.infer<typeof myMembershipSchema>;
export type MyMembershipResponse = z.infer<typeof myMembershipResponseSchema>;
export type JoinRequest = z.infer<typeof joinRequestSchema>;
export type ApproveMemberRequest = z.infer<typeof approveMemberRequestSchema>;
export type MembershipActionResponse = z.infer<typeof membershipActionResponseSchema>;
export type SwitchTenantRequest = z.infer<typeof switchTenantRequestSchema>;
export type SwitchTenantResponse = z.infer<typeof switchTenantResponseSchema>;
