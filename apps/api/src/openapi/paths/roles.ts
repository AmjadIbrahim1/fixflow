import {
  createRoleRequestSchema,
  duplicateRoleRequestSchema,
  roleDetailResponseSchema,
  roleListResponseSchema,
  updateRoleRequestSchema,
} from '@fixflow/contracts';
import { z } from 'zod';

// Side-effect import: installs `.openapi()` on Zod before the calls below run.
import '../extend-zod.js';
import { ErrorEnvelope, registry } from '../registry-core.js';

/** OpenAPI entries for the role editor (P10-T1). */
const RoleListResponse = roleListResponseSchema.openapi('RoleListResponse');
const RoleDetailResponse = roleDetailResponseSchema.openapi('RoleDetailResponse');
const CreateRoleRequest = createRoleRequestSchema.openapi('CreateRoleRequest');
const UpdateRoleRequest = updateRoleRequestSchema.openapi('UpdateRoleRequest');
const DuplicateRoleRequest = duplicateRoleRequestSchema.openapi('DuplicateRoleRequest');

const OrganizationParams = z
  .object({ organizationId: z.string().uuid() })
  .openapi('RoleOrganizationParams');
const RoleParams = z
  .object({ organizationId: z.string().uuid(), roleId: z.string().uuid() })
  .openapi('RolePathParams');

export function registerRolePaths(): void {
  const errorResponse = (description: string) => ({
    description,
    content: { 'application/json': { schema: ErrorEnvelope } },
  });
  const ValidationError = errorResponse('The request did not satisfy the contract.');
  const NoSession = errorResponse('`SESSION_EXPIRED`: sign in again.');
  const GuardError = errorResponse('`FORBIDDEN`: the caller lacks `role.manage`.');
  const NotFound = errorResponse('`NOT_FOUND`: no such role in this organization.');
  const Escalation = errorResponse(
    '`PERMISSION_NOT_HELD`: the caller tried to grant or deny a permission they do not hold.',
  );
  const SystemRole = errorResponse(
    '`SYSTEM_ROLE`: the six shipped roles are read-only; duplicate one instead.',
  );
  const NameTaken = errorResponse('`ROLE_NAME_TAKEN`: this organization already has that name.');

  registry.registerPath({
    method: 'get',
    path: '/api/v1/organizations/{organizationId}/roles',
    tags: ['Roles'],
    summary: 'List roles and the permission catalogue',
    description:
      'Every role with its grants and holder count, plus the catalogue of permissions the product implements. The catalogue is returned because the matrix must be able to offer a first grant — a permission no role holds yet is exactly the one an administrator is about to hand out. Reading the matrix is reading the authority model, so the route requires `role.manage`.',
    security: [{ sessionCookie: [] }],
    request: { params: OrganizationParams },
    responses: {
      200: {
        description: 'Roles in product order, and the catalogue.',
        content: { 'application/json': { schema: RoleListResponse } },
      },
      401: NoSession,
      403: GuardError,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/roles',
    tags: ['Roles'],
    summary: 'Create a role',
    description:
      'Creates a tenant role. Every grant — `allow` and `deny` alike — must be a permission the caller holds, otherwise `403 PERMISSION_NOT_HELD` naming the keys (edgeCases Q21). A duplicate name in the organization answers `409 ROLE_NAME_TAKEN`.',
    security: [{ sessionCookie: [] }],
    request: {
      params: OrganizationParams,
      body: { content: { 'application/json': { schema: CreateRoleRequest } } },
    },
    responses: {
      201: {
        description: 'The created role.',
        content: { 'application/json': { schema: RoleDetailResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: Escalation,
      409: NameTaken,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/roles/{roleId}/duplicate',
    tags: ['Roles'],
    summary: 'Duplicate a role',
    description:
      'Copies any role — including one of the six shipped roles — into an editable tenant role carrying the same matrix. This is the supported way to "change" a system role: the shipped ones are read-only so nobody can delete the role that administers their own workspace (edgeCases Q22). The caller must hold every permission being copied.',
    security: [{ sessionCookie: [] }],
    request: {
      params: RoleParams,
      body: { content: { 'application/json': { schema: DuplicateRoleRequest } } },
    },
    responses: {
      201: {
        description: 'The copy.',
        content: { 'application/json': { schema: RoleDetailResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: Escalation,
      404: NotFound,
      409: NameTaken,
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/v1/organizations/{organizationId}/roles/{roleId}',
    tags: ['Roles'],
    summary: 'Edit a tenant role',
    description:
      'Renames a role, edits its description, replaces its permission matrix, or disables it. `grants` replaces the matrix rather than merging into it, so removing a permission is expressible. A disabled role grants nothing — not even the permissions it still lists — and stays in the list so the history of who could do what survives a temporary revoke (edgeCases Q18). System roles answer `409 SYSTEM_ROLE`.',
    security: [{ sessionCookie: [] }],
    request: {
      params: RoleParams,
      body: { content: { 'application/json': { schema: UpdateRoleRequest } } },
    },
    responses: {
      200: {
        description: 'The role after the edit.',
        content: { 'application/json': { schema: RoleDetailResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: Escalation,
      404: NotFound,
      409: SystemRole,
    },
  });
}
