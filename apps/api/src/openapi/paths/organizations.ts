import {
  acceptedResponseSchema,
  approveMemberRequestSchema,
  createOrganizationRequestSchema,
  createOrganizationResponseSchema,
  joinRequestSchema,
  memberListResponseSchema,
  memberSummarySchema,
  membershipActionResponseSchema,
  myMembershipResponseSchema,
  myMembershipSchema,
  organizationSearchQuerySchema,
  organizationSearchResponseSchema,
  organizationSummarySchema,
  roleSummarySchema,
  switchTenantRequestSchema,
  switchTenantResponseSchema,
} from '@fixflow/contracts';
import { z } from 'zod';

// Side-effect import: installs `.openapi()` on Zod before the calls below run.
import '../extend-zod.js';
import { ErrorEnvelope, registry } from '../registry.js';

/**
 * OpenAPI entries for organizations, membership, and the session's tenant.
 *
 * Built from the same contract schemas the routers validate with, so a field
 * added to a contract appears here without anyone remembering to update it.
 */
const OrganizationSummary = organizationSummarySchema.openapi('OrganizationSummary');
const OrganizationSearchQuery = organizationSearchQuerySchema.openapi('OrganizationSearchQuery');
const OrganizationSearchResponse = organizationSearchResponseSchema.openapi(
  'OrganizationSearchResponse',
);
const CreateOrganizationRequest = createOrganizationRequestSchema.openapi(
  'CreateOrganizationRequest',
);
const CreateOrganizationResponse = createOrganizationResponseSchema.openapi(
  'CreateOrganizationResponse',
);
const RoleSummary = roleSummarySchema.openapi('RoleSummary');
const MyMembership = myMembershipSchema.openapi('MyMembership');
const MyMembershipResponse = myMembershipResponseSchema.openapi('MyMembershipResponse');
const JoinRequest = joinRequestSchema.openapi('JoinRequest');
const ApproveMemberRequest = approveMemberRequestSchema.openapi('ApproveMemberRequest');
const MembershipActionResponse = membershipActionResponseSchema.openapi('MembershipActionResponse');
const AcceptedMembershipResponse = acceptedResponseSchema.openapi('AcceptedMembershipResponse');
const SwitchTenantRequest = switchTenantRequestSchema.openapi('SwitchTenantRequest');
const SwitchTenantResponse = switchTenantResponseSchema.openapi('SwitchTenantResponse');
const MembershipParams = z
  .object({ organizationId: z.string().uuid(), membershipId: z.string().uuid() })
  .openapi('MembershipParams');
const MemberSummary = memberSummarySchema.openapi('MemberSummary');
const MemberListResponse = memberListResponseSchema.openapi('MemberListResponse');
const OrganizationParams = z
  .object({ organizationId: z.string().uuid() })
  .openapi('OrganizationParams');

export function registerOrganizationPaths(): void {
  const errorResponse = (description: string) => ({
    description,
    content: { 'application/json': { schema: ErrorEnvelope } },
  });
  const ValidationError = errorResponse('The request did not satisfy the contract.');

  registry.registerPath({
    method: 'get',
    path: '/api/v1/organizations/search',
    tags: ['Organizations'],
    summary: 'Search the public organization directory',
    description:
      'Unauthenticated on purpose: a resident searches for the building they live in *before* they belong anywhere. Returns at most ten organizations with exactly three fields each — id, name, slug. No member counts, no addresses, no activity (edgeCases Q9).',
    request: { query: OrganizationSearchQuery },
    responses: {
      200: {
        description: 'Organizations whose name contains the query, ordered by name.',
        content: { 'application/json': { schema: OrganizationSearchResponse } },
      },
      400: ValidationError,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations',
    tags: ['Organizations'],
    summary: 'Create an organization',
    description:
      'Creates the tenant, its six system roles, its public directory entry, and an **active** membership for the caller holding `org_admin` with all eighteen permissions — in one transaction. Refused with 409 when the caller already has a pending or active membership (rule R1) or when the slug is taken. The session cookie is re-issued with the same id, now pointing at the new tenant.',
    security: [{ sessionCookie: [] }],
    request: {
      body: { content: { 'application/json': { schema: CreateOrganizationRequest } } },
    },
    responses: {
      201: {
        description: 'The tenant exists and the caller administers it.',
        content: { 'application/json': { schema: CreateOrganizationResponse } },
      },
      400: ValidationError,
      401: errorResponse('`SESSION_EXPIRED`: sign in again.'),
      409: errorResponse('`SINGLE_MEMBERSHIP`, or `CONFLICT` when the slug is taken.'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/memberships/me',
    tags: ['Memberships'],
    summary: 'The caller’s own membership',
    description:
      'Answers `{ "data": null }` for a verified user who belongs to nothing yet — the first-run state, not an error. A suspended row is reported rather than hidden, so the UI can say "your request was not approved" instead of "you belong to nothing".',
    security: [{ sessionCookie: [] }],
    responses: {
      200: {
        description: 'The membership, or null.',
        content: { 'application/json': { schema: MyMembershipResponse } },
      },
      401: errorResponse('`SESSION_EXPIRED`: sign in again.'),
      404: errorResponse('The organization behind the membership is no longer available.'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/memberships/join',
    tags: ['Memberships'],
    summary: 'Ask to join an organization',
    description:
      'Creates one **pending** membership for the caller and emails every active member who holds `member.manage`. Answers 409 when the caller already has a pending or active membership (rule R1). Nothing in the tenant becomes readable until a manager approves the request.',
    security: [{ sessionCookie: [] }],
    request: { body: { content: { 'application/json': { schema: JoinRequest } } } },
    responses: {
      202: {
        description: 'The request is stored and the tenant’s managers have been emailed.',
        content: { 'application/json': { schema: AcceptedMembershipResponse } },
      },
      400: ValidationError,
      401: errorResponse('`SESSION_EXPIRED`: sign in again.'),
      404: errorResponse('`NOT_FOUND`: no organization with that id.'),
      409: errorResponse('`SINGLE_MEMBERSHIP`: a membership or request already exists.'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/organizations/{organizationId}/members',
    tags: ['Memberships'],
    summary: 'List the members of an organization',
    description:
      'The first route behind the tenant and permission guards (P3-T9), and the shape every future tenant route follows: no session is `401`; a stranger gets `404` rather than learning the tenant exists; an applicant gets `403 MEMBERSHIP_PENDING`; a member whose roles grant nothing gets `403 FORBIDDEN`. Permissions are recomputed on every request, so revoking `member.manage` takes effect on the caller’s next click.',
    security: [{ sessionCookie: [] }],
    request: { params: OrganizationParams },
    responses: {
      200: {
        description: 'Every membership of the tenant, newest first, with roles.',
        content: { 'application/json': { schema: MemberListResponse } },
      },
      400: ValidationError,
      401: errorResponse('`SESSION_EXPIRED`: sign in again.'),
      403: errorResponse('`FORBIDDEN`, `MEMBERSHIP_PENDING`, or `MEMBERSHIP_REJECTED`.'),
      404: errorResponse('`NOT_FOUND`: the caller does not belong to this organization.'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/members/{membershipId}/approve',
    tags: ['Memberships'],
    summary: 'Approve a join request',
    description:
      'Requires `member.manage` in that organization. Activates the membership and assigns the given role, or the `resident` role when none is given — the narrowest of the six shipped roles, holding no permissions. Answers `MEMBERSHIP_PENDING` when the *caller* is still pending, and 404 when the membership belongs to another tenant.',
    security: [{ sessionCookie: [] }],
    request: {
      params: MembershipParams,
      body: { content: { 'application/json': { schema: ApproveMemberRequest } } },
    },
    responses: {
      200: {
        description: 'The membership is active.',
        content: { 'application/json': { schema: MembershipActionResponse } },
      },
      400: ValidationError,
      401: errorResponse('`SESSION_EXPIRED`: sign in again.'),
      403: errorResponse('`FORBIDDEN`, `MEMBERSHIP_PENDING`, or `MEMBERSHIP_REJECTED`.'),
      404: errorResponse('`NOT_FOUND`: no such membership in this organization.'),
      409: errorResponse('`ILLEGAL_TRANSITION`: the request is no longer pending.'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/members/{membershipId}/reject',
    tags: ['Memberships'],
    summary: 'Refuse a join request',
    description:
      'Requires `member.manage`. The row becomes `suspended` instead of disappearing: the decision is part of the membership’s history, and a later request flips the same row back to `pending` instead of colliding with the (tenant, user) unique constraint. The requester is emailed.',
    security: [{ sessionCookie: [] }],
    request: { params: MembershipParams },
    responses: {
      200: {
        description: 'The request was refused.',
        content: { 'application/json': { schema: MembershipActionResponse } },
      },
      400: ValidationError,
      401: errorResponse('`SESSION_EXPIRED`: sign in again.'),
      403: errorResponse('`FORBIDDEN`, `MEMBERSHIP_PENDING`, or `MEMBERSHIP_REJECTED`.'),
      404: errorResponse('`NOT_FOUND`: no such membership in this organization.'),
      409: errorResponse('`ILLEGAL_TRANSITION`: the request is no longer pending.'),
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/api/v1/organizations/{organizationId}/members/{membershipId}',
    tags: ['Memberships'],
    summary: 'Remove a member',
    description:
      'Requires `member.manage`. Suspends the membership — the row stays so a former member still resolves on the work they completed (edgeCases Q15) — and destroys **every session** that member holds, so removal takes effect on the next request rather than at the end of the session lifetime. Refused with `LAST_ADMIN` when the target is the only active administrator.',
    security: [{ sessionCookie: [] }],
    request: { params: MembershipParams },
    responses: {
      204: { description: 'The membership is suspended and the member is signed out.' },
      400: ValidationError,
      401: errorResponse('`SESSION_EXPIRED`: sign in again.'),
      403: errorResponse('`FORBIDDEN`, `MEMBERSHIP_PENDING`, or `MEMBERSHIP_REJECTED`.'),
      404: errorResponse('`NOT_FOUND`: no such membership in this organization.'),
      409: errorResponse('`LAST_ADMIN` or `ILLEGAL_TRANSITION`.'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/auth/session/tenant',
    tags: ['Auth'],
    summary: 'Switch the active organization',
    description:
      'Rule R1 gives a user at most one active membership, so this can only confirm the current tenant or refuse a different one with `SINGLE_MEMBERSHIP`. It exists so a client that believes it switched gets an answer instead of a silent success. A session opened while the request was pending picks the tenant up here.',
    security: [{ sessionCookie: [] }],
    request: {
      body: { content: { 'application/json': { schema: SwitchTenantRequest } } },
    },
    responses: {
      200: {
        description: 'The session now acts in the requested tenant.',
        content: { 'application/json': { schema: SwitchTenantResponse } },
      },
      400: ValidationError,
      401: errorResponse('`SESSION_EXPIRED`: sign in again.'),
      403: errorResponse('`MEMBERSHIP_PENDING`: the request is still awaiting approval.'),
      404: errorResponse('`NOT_FOUND`: the caller belongs to no organization.'),
      409: errorResponse('`SINGLE_MEMBERSHIP`: a different tenant is already active.'),
    },
  });

  // Registers the models under `components` instead of inlining them everywhere.
  const components = [
    ['OrganizationSummary', OrganizationSummary],
    ['OrganizationSearchQuery', OrganizationSearchQuery],
    ['OrganizationSearchResponse', OrganizationSearchResponse],
    ['CreateOrganizationRequest', CreateOrganizationRequest],
    ['CreateOrganizationResponse', CreateOrganizationResponse],
    ['RoleSummary', RoleSummary],
    ['MyMembership', MyMembership],
    ['MyMembershipResponse', MyMembershipResponse],
    ['JoinRequest', JoinRequest],
    ['ApproveMemberRequest', ApproveMemberRequest],
    ['MembershipActionResponse', MembershipActionResponse],
    ['AcceptedMembershipResponse', AcceptedMembershipResponse],
    ['MembershipParams', MembershipParams],
    ['MemberSummary', MemberSummary],
    ['MemberListResponse', MemberListResponse],
    ['OrganizationParams', OrganizationParams],
    ['SwitchTenantRequest', SwitchTenantRequest],
    ['SwitchTenantResponse', SwitchTenantResponse],
  ] as const;

  for (const [name, schema] of components) {
    registry.register(name, schema);
  }
}
