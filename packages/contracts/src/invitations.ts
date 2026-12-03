import { z } from 'zod';

import { emailSchema, passwordSchema, personNameSchema } from './auth.js';
import { roleSummarySchema } from './memberships.js';
import { organizationSummarySchema } from './organizations.js';

/**
 * Invitations and the member roster (P10-T2).
 *
 * Two audiences share this file, and the shapes are split accordingly:
 *
 *  - the **administration** surface (`roster`, `invitation`): everything an
 *    operator needs to run a tenant, behind `member.manage`;
 *  - the **public** surface (`preview`, `accept`): what a person holding an
 *    emailed link is allowed to see before they have any session at all.
 *
 * The public shapes are deliberately three fields. A token is a bearer
 * credential, so whoever holds it may learn *which organization invited this
 * address*, but nothing else about the tenant (edgeCases Q9).
 */

/** One live invitation, as the roster screen lists it. */
export const invitationSummarySchema = z.object({
  id: z.string().uuid(),
  /** Stored lower-cased; the address the mail was sent to. */
  email: z.string(),
  role: roleSummarySchema,
  /** Seven days after it was issued (edgeCases Q12). */
  expiresAt: z.string().datetime(),
  createdAt: z.string().datetime(),
});

export const invitationListResponseSchema = z.object({
  data: z.array(invitationSummarySchema),
});

export const invitationResponseSchema = z.object({
  invitation: invitationSummarySchema,
});

/**
 * A new invitation.
 *
 * `roleId` is optional and defaults to the tenant's `resident` role: the
 * narrowest of the six shipped roles, which holds no administrative capability
 * until an admin decides otherwise.
 */
export const createInvitationRequestSchema = z
  .object({
    email: emailSchema,
    roleId: z.string().uuid().optional(),
  })
  .strict();

/**
 * The token as it arrives from the link. `.min(40)` matches the 43 characters a
 * 32-byte base64url value produces, so a truncated or hand-typed link is a 400
 * instead of a database lookup that could never match.
 */
const tokenSchema = z.string().trim().min(40).max(200);

export const invitationPreviewRequestSchema = z.object({ token: tokenSchema }).strict();

export const invitationPreviewResponseSchema = z.object({
  organization: organizationSummarySchema,
  /** The address the invitation was sent to — the person who may accept it. */
  email: z.string(),
  /** Whether an account already exists, which decides password or sign-in. */
  hasAccount: z.boolean(),
  expiresAt: z.string().datetime(),
});

/**
 * Accepting an invitation.
 *
 * `name` and `password` are required only when no account exists for the invited
 * address. The server says which case it is with `preview`, and enforces it here:
 * a password on an existing account is ignored, because the invitation proves
 * the address, not a new credential.
 */
export const acceptInvitationRequestSchema = z
  .object({
    token: tokenSchema,
    name: personNameSchema.optional(),
    password: passwordSchema.optional(),
  })
  .strict();

export const acceptInvitationResponseSchema = z.object({
  organization: organizationSummarySchema,
  /** `true` when an existing account was linked rather than created. */
  hasAccount: z.boolean(),
});

/**
 * The slim role picker (P10-T1 §22.6).
 *
 * The matrix read requires `role.manage` because it is the tenant's authority
 * model. An approval or invitation dialog only needs a name and an id, so it
 * gets a projection behind `member.manage` instead of widening that read.
 */
export const roleOptionSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  systemKey: z.string().nullable(),
  isDisabled: z.boolean(),
});

export const roleOptionsResponseSchema = z.object({
  data: z.array(roleOptionSchema),
});

/**
 * Replaces the roles a member holds.
 *
 * Replacement, not merging: the roster editor saves the set on screen, and a
 * merge could never express "this role is gone". At least one role is required —
 * a member with no roles can sign in and see nothing, which looks like a bug to
 * everyone except the person who arranged it.
 */
export const replaceMemberRolesRequestSchema = z
  .object({
    roleIds: z
      .array(z.string().uuid())
      .min(1)
      .max(20)
      .refine((ids) => new Set(ids).size === ids.length, {
        message: 'a role may appear at most once',
      }),
  })
  .strict();

export const memberRolesResponseSchema = z.object({
  roles: z.array(roleSummarySchema),
});

export type InvitationSummary = z.infer<typeof invitationSummarySchema>;
export type InvitationListResponse = z.infer<typeof invitationListResponseSchema>;
export type InvitationResponse = z.infer<typeof invitationResponseSchema>;
export type CreateInvitationRequest = z.infer<typeof createInvitationRequestSchema>;
export type InvitationPreviewRequest = z.infer<typeof invitationPreviewRequestSchema>;
export type InvitationPreviewResponse = z.infer<typeof invitationPreviewResponseSchema>;
export type AcceptInvitationRequest = z.infer<typeof acceptInvitationRequestSchema>;
export type AcceptInvitationResponse = z.infer<typeof acceptInvitationResponseSchema>;
export type RoleOption = z.infer<typeof roleOptionSchema>;
export type RoleOptionsResponse = z.infer<typeof roleOptionsResponseSchema>;
export type ReplaceMemberRolesRequest = z.infer<typeof replaceMemberRolesRequestSchema>;
export type MemberRolesResponse = z.infer<typeof memberRolesResponseSchema>;
