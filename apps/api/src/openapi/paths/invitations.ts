import {
  acceptInvitationRequestSchema,
  acceptInvitationResponseSchema,
  createInvitationRequestSchema,
  invitationListResponseSchema,
  invitationPreviewRequestSchema,
  invitationPreviewResponseSchema,
  invitationResponseSchema,
  memberRolesResponseSchema,
  replaceMemberRolesRequestSchema,
  roleOptionsResponseSchema,
} from '@fixflow/contracts';
import { z } from 'zod';

// Side-effect import: installs `.openapi()` on Zod before the calls below run.
import '../extend-zod.js';
import { ErrorEnvelope, registry } from '../registry-core.js';

/** OpenAPI entries for invitations and the member roster (P10-T2). */
const InvitationListResponse = invitationListResponseSchema.openapi('InvitationListResponse');
const InvitationResponse = invitationResponseSchema.openapi('InvitationResponse');
const InvitationPreviewResponse = invitationPreviewResponseSchema.openapi(
  'InvitationPreviewResponse',
);
const AcceptInvitationResponse = acceptInvitationResponseSchema.openapi('AcceptInvitationResponse');
const CreateInvitationRequest = createInvitationRequestSchema.openapi('CreateInvitationRequest');
const InvitationPreviewRequest = invitationPreviewRequestSchema.openapi('InvitationPreviewRequest');
const AcceptInvitationRequest = acceptInvitationRequestSchema.openapi('AcceptInvitationRequest');
const RoleOptionsResponse = roleOptionsResponseSchema.openapi('RoleOptionsResponse');
const MemberRolesResponse = memberRolesResponseSchema.openapi('MemberRolesResponse');
const ReplaceMemberRolesRequest = replaceMemberRolesRequestSchema.openapi(
  'ReplaceMemberRolesRequest',
);

const OrganizationParams = z
  .object({ organizationId: z.string().uuid() })
  .openapi('InvitationOrganizationParams');
const InvitationParams = z
  .object({ organizationId: z.string().uuid(), invitationId: z.string().uuid() })
  .openapi('InvitationPathParams');
const MemberParams = z
  .object({ organizationId: z.string().uuid(), membershipId: z.string().uuid() })
  .openapi('InvitationMemberPathParams');
const StatusResponse = z.object({ status: z.string() }).openapi('MembershipStatusResponse');

export function registerInvitationPaths(): void {
  const errorResponse = (description: string) => ({
    description,
    content: { 'application/json': { schema: ErrorEnvelope } },
  });
  const ValidationError = errorResponse('The request did not satisfy the contract.');
  const NoSession = errorResponse('`SESSION_EXPIRED`: sign in again.');
  const GuardError = errorResponse('`FORBIDDEN`: the caller lacks `member.manage`.');
  const NotFound = errorResponse('`NOT_FOUND`: no such invitation, role, or member.');
  const TokenInvalid = errorResponse('`TOKEN_INVALID`: the link does not exist.');
  const TokenGone = errorResponse(
    '`TOKEN_EXPIRED` or `TOKEN_USED` (410): the link has expired or was replaced.',
  );
  const AddressTaken = errorResponse(
    '`EMAIL_TAKEN` / `SINGLE_MEMBERSHIP` (409): the address already belongs to an organization.',
  );

  registry.registerPath({
    method: 'get',
    path: '/api/v1/organizations/{organizationId}/invitations',
    tags: ['Invitations'],
    summary: 'List live invitations',
    description:
      'Every invitation that has not been accepted, revoked, or replaced. Requires `member.manage`: an outstanding invitation reveals an address the tenant intends to hire.',
    security: [{ sessionCookie: [] }],
    request: { params: OrganizationParams },
    responses: {
      200: {
        description: 'The live invitations, newest first.',
        content: { 'application/json': { schema: InvitationListResponse } },
      },
      401: NoSession,
      403: GuardError,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/invitations',
    tags: ['Invitations'],
    summary: 'Invite an address',
    description:
      "Creates a seven-day invitation (edge Q12); the role defaults to the tenant's `resident`. An address with a live membership here answers `409 EMAIL_TAKEN`, and one that belongs to another organization answers `409 SINGLE_MEMBERSHIP` (edge Q13). Any earlier live invitation for the address is revoked in the same transaction, so exactly one link works.",
    security: [{ sessionCookie: [] }],
    request: {
      params: OrganizationParams,
      body: { content: { 'application/json': { schema: CreateInvitationRequest } } },
    },
    responses: {
      201: {
        description: 'The invitation that was sent.',
        content: { 'application/json': { schema: InvitationResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: NotFound,
      409: AddressTaken,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/invitations/{invitationId}/resend',
    tags: ['Invitations'],
    summary: 'Resend an invitation',
    description:
      'Revokes the existing invitation and issues a new one with a new token and a fresh seven-day expiry. The previous link answers `410 TOKEN_USED` rather than silently failing, and the revoked row remains as its history (edge Q12).',
    security: [{ sessionCookie: [] }],
    request: { params: InvitationParams },
    responses: {
      200: {
        description: 'The replacement invitation.',
        content: { 'application/json': { schema: InvitationResponse } },
      },
      401: NoSession,
      403: GuardError,
      404: NotFound,
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/api/v1/organizations/{organizationId}/invitations/{invitationId}',
    tags: ['Invitations'],
    summary: 'Withdraw an invitation',
    description:
      "Marks the invitation revoked. The row stays: an offer that was withdrawn is part of the address's history, and the token must answer `410 TOKEN_USED` afterwards.",
    security: [{ sessionCookie: [] }],
    request: { params: InvitationParams },
    responses: {
      204: { description: 'Revoked.' },
      401: NoSession,
      403: GuardError,
      404: NotFound,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/organizations/{organizationId}/roles/options',
    tags: ['Invitations'],
    summary: 'List assignable roles (id and name only)',
    description:
      'A projection for the invitation and approval dialogs: id, name, system key, and the disabled flag. The permission matrix stays behind `role.manage`; this requires only `member.manage`, the capability the roster screen already needs.',
    security: [{ sessionCookie: [] }],
    request: { params: OrganizationParams },
    responses: {
      200: {
        description: 'The roles in product order.',
        content: { 'application/json': { schema: RoleOptionsResponse } },
      },
      401: NoSession,
      403: GuardError,
    },
  });

  registry.registerPath({
    method: 'put',
    path: '/api/v1/organizations/{organizationId}/members/{membershipId}/roles',
    tags: ['Invitations'],
    summary: "Replace a member's roles",
    description:
      'Replaces the whole set, never merges. Every permission the chosen roles carry must be held by the caller (edge Q21, `403 PERMISSION_NOT_HELD`), and the last administrator cannot lose `org_admin` (edge Q14).',
    security: [{ sessionCookie: [] }],
    request: {
      params: MemberParams,
      body: { content: { 'application/json': { schema: ReplaceMemberRolesRequest } } },
    },
    responses: {
      200: {
        description: 'The roles now held.',
        content: { 'application/json': { schema: MemberRolesResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: NotFound,
      409: errorResponse('`LAST_ADMIN` / `ILLEGAL_TRANSITION`: the change would break the tenant.'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/members/{membershipId}/suspend',
    tags: ['Invitations'],
    summary: 'Suspend a member',
    description:
      'Ends access immediately — sessions and sockets are destroyed — while keeping the grants, so a reactivation restores the member exactly as they were. A removal drops the grants instead. The last administrator cannot be suspended (edge Q14).',
    security: [{ sessionCookie: [] }],
    request: { params: MemberParams },
    responses: {
      200: {
        description: 'The new status.',
        content: { 'application/json': { schema: StatusResponse } },
      },
      401: NoSession,
      403: GuardError,
      404: NotFound,
      409: errorResponse(
        '`LAST_ADMIN` / `ILLEGAL_TRANSITION`: the membership cannot be suspended.',
      ),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/members/{membershipId}/reactivate',
    tags: ['Invitations'],
    summary: 'Reactivate a suspended member',
    description:
      'Restores a suspended membership that still holds roles. A removed member or a refused applicant holds none and answers `409 ILLEGAL_TRANSITION` — they are invited again. Refused with `409 SINGLE_MEMBERSHIP` if the person joined another organization in the meantime (rule R1).',
    security: [{ sessionCookie: [] }],
    request: { params: MemberParams },
    responses: {
      200: {
        description: 'The new status.',
        content: { 'application/json': { schema: StatusResponse } },
      },
      401: NoSession,
      403: GuardError,
      404: NotFound,
      409: errorResponse('`ILLEGAL_TRANSITION` / `SINGLE_MEMBERSHIP`.'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/invitations/preview',
    tags: ['Invitations'],
    summary: 'Read an invitation link (public)',
    description:
      'No session: the token is the authority. Answers the organization\'s public name, the invited address, whether an account exists (which decides "choose a password" versus "sign in"), and the expiry. Nothing else about the tenant is disclosed (edge Q9).',
    request: {
      body: { content: { 'application/json': { schema: InvitationPreviewRequest } } },
    },
    responses: {
      200: {
        description: 'The invitation behind the link.',
        content: { 'application/json': { schema: InvitationPreviewResponse } },
      },
      400: TokenInvalid,
      410: TokenGone,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/invitations/accept',
    tags: ['Invitations'],
    summary: 'Accept an invitation (public)',
    description:
      'Links an existing account, or creates one with the supplied name and password. A new account is marked verified: the link reached the inbox, which is the proof. The invitation is then spent, so a replay answers `410 TOKEN_USED`.',
    request: {
      body: { content: { 'application/json': { schema: AcceptInvitationRequest } } },
    },
    responses: {
      200: {
        description: 'The organization the caller joined.',
        content: { 'application/json': { schema: AcceptInvitationResponse } },
      },
      400: errorResponse(
        '`TOKEN_INVALID` or `VALIDATION_ERROR` (a new account needs a name and a password).',
      ),
      409: errorResponse(
        '`SINGLE_MEMBERSHIP` / `EMAIL_TAKEN`: the address is already in an organization.',
      ),
      410: TokenGone,
    },
  });
}
