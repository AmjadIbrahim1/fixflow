import {
  categoryBranchSchema,
  categoryLeafSchema,
  categoryListQuerySchema,
  categoryListResponseSchema,
  categoryPrioritySchema,
  categoryRootSchema,
  createCategoryRequestSchema,
  updateCategoryRequestSchema,
} from '@fixflow/contracts';
import { z } from 'zod';

// Side-effect import: installs `.openapi()` on Zod before the calls below run.
import '../extend-zod.js';
import { ErrorEnvelope, registry } from '../registry-core.js';

/**
 * OpenAPI entries for categories (P5-T1).
 *
 * The tree is described as three explicit levels (root → branch → leaf) rather
 * than as a recursive schema: depth is capped at three by the product, and the
 * document cannot express a self-referencing Zod schema without hand-written
 * `$ref`s that would drift from the contract the router validates with.
 */
const CategoryNode = categoryRootSchema.openapi('CategoryNode');
const CategoryLeaf = categoryLeafSchema.openapi('CategoryNodeLeaf');
const CategoryBranch = categoryBranchSchema.openapi('CategoryNodeBranch');
const CategoryPriority = categoryPrioritySchema.openapi('CategoryPriority');
const CategoryListQuery = categoryListQuerySchema.openapi('CategoryListQuery');
const CategoryListResponse = categoryListResponseSchema.openapi('CategoryListResponse');
const CreateCategoryRequest = createCategoryRequestSchema.openapi('CreateCategoryRequest');
const UpdateCategoryRequest = updateCategoryRequestSchema.openapi('UpdateCategoryRequest');
const CategoryPathParams = z
  .object({ organizationId: z.string().uuid(), categoryId: z.string().uuid() })
  .openapi('CategoryPathParams');

export function registerCategoryPaths(): void {
  const errorResponse = (description: string) => ({
    description,
    content: { 'application/json': { schema: ErrorEnvelope } },
  });
  const ValidationError = errorResponse('The request did not satisfy the contract.');
  const GuardError = errorResponse('`FORBIDDEN`, `MEMBERSHIP_PENDING`, or `MEMBERSHIP_REJECTED`.');
  const NotFound = errorResponse('`NOT_FOUND`: no such row **in this organization**.');
  const NoSession = errorResponse('`SESSION_EXPIRED`: sign in again.');

  registry.registerPath({
    method: 'get',
    path: '/api/v1/organizations/{organizationId}/categories',
    tags: ['Categories'],
    summary: 'The category tree',
    description:
      'Nested, ordered by `sort` and then by name. By default every category that cannot be chosen is omitted **with its subtree** — a hidden parent whose children appeared at the root would be a picker offering "Gas leak" with no idea where it came from. `includeDisabled=true` returns everything live and sets `effectiveDisabled` (true when the node or any ancestor is disabled), which is the management view.',
    security: [{ sessionCookie: [] }],
    request: {
      params: CategoryPathParams.omit({ categoryId: true }),
      query: CategoryListQuery,
    },
    responses: {
      200: {
        description: 'The tree.',
        content: { 'application/json': { schema: CategoryListResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/categories',
    tags: ['Categories'],
    summary: 'Create a category',
    description:
      'Requires `category.manage`. `parentId` nests the new category; the tree is limited to **three levels** and a fourth answers `400 DEPTH_EXCEEDED`. `defaultPriority` is the priority a request inherits when this category is chosen (R4) — the manager can still override it, and the SLA is computed from the final stored priority.',
    security: [{ sessionCookie: [] }],
    request: {
      params: CategoryPathParams.omit({ categoryId: true }),
      body: { content: { 'application/json': { schema: CreateCategoryRequest } } },
    },
    responses: {
      201: {
        description: 'The category exists (a leaf).',
        content: { 'application/json': { schema: CategoryLeaf } },
      },
      400: errorResponse(
        '`VALIDATION_ERROR`, or `DEPTH_EXCEEDED` when the tree is already three deep.',
      ),
      401: NoSession,
      403: GuardError,
      404: errorResponse('`NOT_FOUND`: the parent category is not in this organization.'),
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/v1/organizations/{organizationId}/categories/{categoryId}',
    tags: ['Categories'],
    summary: 'Update, re-parent, or disable a category',
    description:
      'Requires `category.manage`. `parentId: null` moves the category to the root. A move is refused with `400 VALIDATION_ERROR` when the target is the category itself or one of its descendants (a cycle would detach the branch from every root and hide it from every picker), and with `400 DEPTH_EXCEEDED` when the moved subtree would exceed three levels. Disabling is `isDisabled: true`: the category stops being offered for new requests, while existing records keep it (edgeCases E44).',
    security: [{ sessionCookie: [] }],
    request: {
      params: CategoryPathParams,
      body: { content: { 'application/json': { schema: UpdateCategoryRequest } } },
    },
    responses: {
      200: {
        description: 'The updated category, with an empty `children` array.',
        content: { 'application/json': { schema: CategoryLeaf } },
      },
      400: errorResponse('`VALIDATION_ERROR` (cycle) or `DEPTH_EXCEEDED`.'),
      401: NoSession,
      403: GuardError,
      404: NotFound,
    },
  });

  const components = [
    ['CategoryNode', CategoryNode],
    ['CategoryNodeLeaf', CategoryLeaf],
    ['CategoryNodeBranch', CategoryBranch],
    ['CategoryPriority', CategoryPriority],
    ['CategoryListQuery', CategoryListQuery],
    ['CategoryListResponse', CategoryListResponse],
    ['CreateCategoryRequest', CreateCategoryRequest],
    ['UpdateCategoryRequest', UpdateCategoryRequest],
    ['CategoryPathParams', CategoryPathParams],
  ] as const;

  for (const [name, schema] of components) {
    registry.register(name, schema);
  }
}
