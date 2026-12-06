import {
  assetDetailResponseSchema,
  assetHistoryEntrySchema,
  assetListQuerySchema,
  assetListResponseSchema,
  assetSummarySchema,
  createAssetRequestSchema,
  updateAssetRequestSchema,
} from '@fixflow/contracts';
import { z } from 'zod';

// Side-effect import: installs `.openapi()` on Zod before the calls below run.
import '../extend-zod.js';
import { ErrorEnvelope, registry } from '../registry-core.js';

/** OpenAPI entries for assets (P4-T3), built from the router's own schemas. */
const AssetSummary = assetSummarySchema.openapi('AssetSummary');
const AssetListQuery = assetListQuerySchema.openapi('AssetListQuery');
const AssetListResponse = assetListResponseSchema.openapi('AssetListResponse');
const CreateAssetRequest = createAssetRequestSchema.openapi('CreateAssetRequest');
const UpdateAssetRequest = updateAssetRequestSchema.openapi('UpdateAssetRequest');
const AssetHistoryEntry = assetHistoryEntrySchema.openapi('AssetHistoryEntry');
const AssetDetailResponse = assetDetailResponseSchema.openapi('AssetDetailResponse');
const AssetPathParams = z
  .object({ organizationId: z.string().uuid(), assetId: z.string().uuid() })
  .openapi('AssetPathParams');

export function registerAssetPaths(): void {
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
    path: '/api/v1/organizations/{organizationId}/assets',
    tags: ['Assets'],
    summary: 'List assets',
    description:
      'Newest first, keyset-paginated. Filter by `propertyId`, `unitId`, `status`, or `q` (name, serial, category). **The picker query is `status=active`**: it is what a request form asks when it offers "which asset is this about?", and retired assets are deliberately absent from it (edgeCases E37).',
    security: [{ sessionCookie: [] }],
    request: {
      params: AssetPathParams.omit({ assetId: true }),
      query: AssetListQuery,
    },
    responses: {
      200: {
        description: 'One page of assets.',
        content: { 'application/json': { schema: AssetListResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/assets',
    tags: ['Assets'],
    summary: 'Create an asset',
    description:
      'Requires `asset.manage`. When `unitId` is given it must be a live unit **inside** `propertyId`; a unit in another property is `400` naming `unitId`, and a unit in another tenant is `404`. Serial numbers are unique per tenant among live assets.',
    security: [{ sessionCookie: [] }],
    request: {
      params: AssetPathParams.omit({ assetId: true }),
      body: { content: { 'application/json': { schema: CreateAssetRequest } } },
    },
    responses: {
      201: {
        description: 'The asset exists.',
        content: { 'application/json': { schema: AssetSummary } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: errorResponse('`NOT_FOUND`: the property or unit is not in this organization.'),
      409: errorResponse('`CONFLICT`: the serial is already used by a live asset.'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/organizations/{organizationId}/assets/{assetId}',
    tags: ['Assets'],
    summary: 'One asset with its maintenance history',
    description:
      '`history` is an empty array until `maintenance_requests` lands in P5. The field exists now so a client renders "no history yet" instead of being broken by a field that appears later.',
    security: [{ sessionCookie: [] }],
    request: { params: AssetPathParams },
    responses: {
      200: {
        description: 'The asset and its history.',
        content: { 'application/json': { schema: AssetDetailResponse } },
      },
      400: ValidationError,
      401: NoSession,
      404: NotFound,
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/v1/organizations/{organizationId}/assets/{assetId}',
    tags: ['Assets'],
    summary: 'Update an asset',
    description:
      'Requires `asset.manage`. `unitId: null` moves the asset back to the property itself; any other `unitId` re-runs the same unit-inside-property rule as creation. `serial` and `installedAt` accept `null` to clear them.',
    security: [{ sessionCookie: [] }],
    request: {
      params: AssetPathParams,
      body: { content: { 'application/json': { schema: UpdateAssetRequest } } },
    },
    responses: {
      200: {
        description: 'The updated asset.',
        content: { 'application/json': { schema: AssetSummary } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: NotFound,
      409: errorResponse('`CONFLICT`: the serial is already used by a live asset.'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/assets/{assetId}/retire',
    tags: ['Assets'],
    summary: 'Retire an asset',
    description:
      'Requires `asset.manage`. Takes the asset out of service: it disappears from `status=active` pickers and stays on every history it appears in. Refused with `409 ILLEGAL_TRANSITION` when it is already retired, rather than answering 200 twice and hiding that it was already out of service.',
    security: [{ sessionCookie: [] }],
    request: { params: AssetPathParams },
    responses: {
      200: {
        description: 'The asset is retired.',
        content: { 'application/json': { schema: AssetSummary } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: NotFound,
      409: errorResponse('`ILLEGAL_TRANSITION`: the asset is already retired.'),
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/api/v1/organizations/{organizationId}/assets/{assetId}',
    tags: ['Assets'],
    summary: 'Soft-delete an asset',
    description:
      'Requires `asset.manage`. Distinct from retiring: this says the row itself was a mistake. The row stays so anything that referenced it still resolves.',
    security: [{ sessionCookie: [] }],
    request: { params: AssetPathParams },
    responses: {
      204: { description: 'The asset is hidden from lists.' },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: NotFound,
    },
  });

  const components = [
    ['AssetSummary', AssetSummary],
    ['AssetListQuery', AssetListQuery],
    ['AssetListResponse', AssetListResponse],
    ['CreateAssetRequest', CreateAssetRequest],
    ['UpdateAssetRequest', UpdateAssetRequest],
    ['AssetHistoryEntry', AssetHistoryEntry],
    ['AssetDetailResponse', AssetDetailResponse],
    ['AssetPathParams', AssetPathParams],
  ] as const;

  for (const [name, schema] of components) {
    registry.register(name, schema);
  }
}
