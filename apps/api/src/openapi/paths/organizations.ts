import {
  acceptedResponseSchema,
  approveMemberRequestSchema,
  createOrganizationRequestSchema,
  createOrganizationResponseSchema,
  deleteOrganizationResponseSchema,
  joinRequestSchema,
  memberListResponseSchema,
  memberSummarySchema,
  membershipActionResponseSchema,
  myMembershipResponseSchema,
  myMembershipSchema,
  organizationSearchQuerySchema,
  organizationSearchResponseSchema,
  organizationSettingsResponseSchema,
  organizationSummarySchema,
  resolveOrganizationSlugResponseSchema,
  roleSummarySchema,
  slugSchema,
  switchTenantRequestSchema,
  switchTenantResponseSchema,
  updateOrganizationSettingsRequestSchema,
} from '@fixflow/contracts';
import { z } from 'zod';

// Side-effect import: installs `.openapi()` on Zod before the calls below run.
import '../extend-zod.js';
import { ErrorEnvelope, registry } from '../registry-core.js';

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
const OrganizationSettingsResponse = organizationSettingsResponseSchema.openapi(
  'OrganizationSettingsResponse',
);
const UpdateOrganizationSettingsRequest = updateOrganizationSettingsRequestSchema.openapi(
  'UpdateOrganizationSettingsRequest',
);
const DeleteOrganizationResponse = deleteOrganizationResponseSchema.openapi(
  'DeleteOrganizationResponse',
);
const ResolveOrganizationSlugResponse = resolveOrganizationSlugResponseSchema.openapi(
  'ResolveOrganizationSlugResponse',
);
const SlugParams = z.object({ slug: slugSchema }).openapi('SlugParams');

export function registerOrganizationPaths(): void {
  const errorResponse = (description: string) => ({
    description,
    content: { 'application/json': { schema: ErrorEnvelope } },
  });
  const ValidationError = errorResponse('The request did not satisfy the contract.');

  registry.registerPath({
    method: 'get',
    path: '/api/v1/organizations/resolve/{slug}',
    tags: ['Organizations'],
    summary: 'Resolve a slug to its organization',
    description:
      'Unauthenticated, and the redirect behind a rename: a slug the tenant no longer uses still answers with the organization that owns it **today**, with `redirected: true` (edgeCases Q16). A slug that is live answers `redirected: false`, so a client can tell the two apart without comparing strings. A handle that belonged to a deleted organization answers 404: the directory entry is removed when the tenant ends.',
    request: { params: SlugParams },
    responses: {
      200: {
        description: 'The organization that owns this slug now.',
        content: { 'application/json': { schema: ResolveOrganizationSlugResponse } },
      },
      400: ValidationError,
      404: errorResponse('`NOT_FOUND`: no organization has ever used this slug.'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/organizations/{organizationId}/settings',
    tags: ['Organizations'],
    summary: 'Read the organization settings',
    description:
      'Requires `organization.manage`, which the shipped roles grant only to `org_admin` (P10-T3). Returns the tenant identity and its typed preferences flattened: name, slug, timezone, default locale, the join-approval toggle, the auto-assignment toggle, and the per-technician work-order cap. `organizations.settings` is jsonb and read leniently, so a malformed stored key arrives as its documented default rather than as an error.',
    security: [{ sessionCookie: [] }],
    request: { params: OrganizationParams },
    responses: {
      200: {
        description: 'The organization’s identity and preferences.',
        content: { 'application/json': { schema: OrganizationSettingsResponse } },
      },
      400: ValidationError,
      401: errorResponse('`SESSION_EXPIRED`: sign in again.'),
      403: errorResponse('`FORBIDDEN`, `MEMBERSHIP_PENDING`, or `MEMBERSHIP_REJECTED`.'),
      404: errorResponse('`NOT_FOUND`: the caller does not belong to this organization.'),
      410: errorResponse('`ORGANIZATION_DELETED`: the workspace is closed and awaiting purge.'),
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/v1/organizations/{organizationId}/settings',
    tags: ['Organizations'],
    summary: 'Update the organization settings',
    description:
      'Requires `organization.manage`. Every field is optional, and only the fields present are changed. **Renaming the slug reserves the previous handle** in `slug_history` and moves the public directory entry in the same transaction, so old links keep resolving (edgeCases Q16). A slug that is live, or that another tenant used to have, answers `409 SLUG_TAKEN`. The timezone must be a zone the runtime can format in, because every SLA deadline is computed from it.',
    security: [{ sessionCookie: [] }],
    request: {
      params: OrganizationParams,
      body: { content: { 'application/json': { schema: UpdateOrganizationSettingsRequest } } },
    },
    responses: {
      200: {
        description: 'The settings after the change.',
        content: { 'application/json': { schema: OrganizationSettingsResponse } },
      },
      400: ValidationError,
      401: errorResponse('`SESSION_EXPIRED`: sign in again.'),
      403: errorResponse('`FORBIDDEN`, `MEMBERSHIP_PENDING`, or `MEMBERSHIP_REJECTED`.'),
      404: errorResponse('`NOT_FOUND`: the caller does not belong to this organization.'),
      409: errorResponse('`SLUG_TAKEN`: another organization holds, or held, this handle.'),
      410: errorResponse('`ORGANIZATION_DELETED`: the workspace is closed and awaiting purge.'),
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/api/v1/organizations/{organizationId}',
    tags: ['Organizations'],
    summary: 'Delete the organization',
    description:
      'Requires `organization.manage`. Two phases (edgeCases Q17): access ends **immediately** — the directory entry is removed, so the tenant cannot be found or joined, and every member’s sessions and sockets are destroyed — while the data survives a thirty-day grace window before the worker pumps it, and the objects it stored, out of the database. Answers `410 ORGANIZATION_DELETED` on a second call.',
    security: [{ sessionCookie: [] }],
    request: { params: OrganizationParams },
    responses: {
      200: {
        description: 'Access has ended; the purge is scheduled.',
        content: { 'application/json': { schema: DeleteOrganizationResponse } },
      },
      400: ValidationError,
      401: errorResponse('`SESSION_EXPIRED`: sign in again.'),
      403: errorResponse('`FORBIDDEN`, `MEMBERSHIP_PENDING`, or `MEMBERSHIP_REJECTED`.'),
      404: errorResponse('`NOT_FOUND`: the caller does not belong to this organization.'),
      410: errorResponse('`ORGANIZATION_DELETED`: it was already deleted.'),
    },
  });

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
      'Creates the tenant, its six system roles, its public directory entry, and an **active** membership for the caller holding `org_admin` with the whole permission catalogue — in one transaction. Refused with 409 when the caller already has a pending or active membership (rule R1), when the slug is live, or when another organization used to hold that slug: a former handle stays reserved so its old links keep resolving (edgeCases Q16). The session cookie is re-issued with the same id, now pointing at the new tenant.',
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
      'Creates one membership for the caller and, when the tenant requires approval, emails every active member who holds `member.manage`. Answers 409 when the caller already has a pending or active membership (rule R1). **An organization that has turned approval off gets an active `resident` membership immediately** (P10-T3): open enrolment still needs a role, or the person arrives able to do nothing. Nothing in the tenant becomes readable until the membership is active.',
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
    ['OrganizationSettingsResponse', OrganizationSettingsResponse],
    ['UpdateOrganizationSettingsRequest', UpdateOrganizationSettingsRequest],
    ['DeleteOrganizationResponse', DeleteOrganizationResponse],
    ['ResolveOrganizationSlugResponse', ResolveOrganizationSlugResponse],
    ['SlugParams', SlugParams],
    ['SwitchTenantRequest', SwitchTenantRequest],
    ['SwitchTenantResponse', SwitchTenantResponse],
  ] as const;

  for (const [name, schema] of components) {
    registry.register(name, schema);
  }
}
