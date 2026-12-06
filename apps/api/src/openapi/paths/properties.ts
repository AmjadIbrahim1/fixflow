import {
  addUnitMemberRequestSchema,
  buildingSummarySchema,
  buildingUnitsResponseSchema,
  createBuildingRequestSchema,
  createPropertyRequestSchema,
  createUnitRequestSchema,
  propertyDetailResponseSchema,
  propertyListQuerySchema,
  propertyListResponseSchema,
  propertySummarySchema,
  restorePropertyResponseSchema,
  unitDetailResponseSchema,
  unitMemberSummarySchema,
  unitSummarySchema,
  updateBuildingRequestSchema,
  updatePropertyRequestSchema,
  updateUnitRequestSchema,
} from '@fixflow/contracts';
import { z } from 'zod';

// Side-effect import: installs `.openapi()` on Zod before the calls below run.
import '../extend-zod.js';
import { ErrorEnvelope, registry } from '../registry-core.js';

/**
 * OpenAPI entries for the property hierarchy (P4-T2).
 *
 * Every schema here is the one the router validates with, so a field added to a
 * contract appears in the document without anyone remembering to add it. That is
 * the same rule P3 followed, and the reason the served document can be trusted
 * as the API's description rather than as a summary of it.
 */
const PropertySummary = propertySummarySchema.openapi('PropertySummary');
const PropertyListQuery = propertyListQuerySchema.openapi('PropertyListQuery');
const PropertyListResponse = propertyListResponseSchema.openapi('PropertyListResponse');
const CreatePropertyRequest = createPropertyRequestSchema.openapi('CreatePropertyRequest');
const UpdatePropertyRequest = updatePropertyRequestSchema.openapi('UpdatePropertyRequest');
const BuildingSummary = buildingSummarySchema.openapi('BuildingSummary');
const CreateBuildingRequest = createBuildingRequestSchema.openapi('CreateBuildingRequest');
const UpdateBuildingRequest = updateBuildingRequestSchema.openapi('UpdateBuildingRequest');
const UnitSummary = unitSummarySchema.openapi('UnitSummary');
const CreateUnitRequest = createUnitRequestSchema.openapi('CreateUnitRequest');
const UpdateUnitRequest = updateUnitRequestSchema.openapi('UpdateUnitRequest');
const UnitMemberSummary = unitMemberSummarySchema.openapi('UnitMemberSummary');
const AddUnitMemberRequest = addUnitMemberRequestSchema.openapi('AddUnitMemberRequest');
const PropertyDetailResponse = propertyDetailResponseSchema.openapi('PropertyDetailResponse');
const BuildingUnitsResponse = buildingUnitsResponseSchema.openapi('BuildingUnitsResponse');
const UnitDetailResponse = unitDetailResponseSchema.openapi('UnitDetailResponse');
const RestorePropertyResponse = restorePropertyResponseSchema.openapi('RestorePropertyResponse');

const PropertyPathParams = z
  .object({ organizationId: z.string().uuid(), propertyId: z.string().uuid() })
  .openapi('PropertyPathParams');
const BuildingPathParams = z
  .object({ organizationId: z.string().uuid(), buildingId: z.string().uuid() })
  .openapi('BuildingPathParams');
const UnitPathParams = z
  .object({ organizationId: z.string().uuid(), unitId: z.string().uuid() })
  .openapi('UnitPathParams');
const UnitMemberPathParams = z
  .object({
    organizationId: z.string().uuid(),
    unitId: z.string().uuid(),
    unitMemberId: z.string().uuid(),
  })
  .openapi('UnitMemberPathParams');

export function registerPropertyPaths(): void {
  const errorResponse = (description: string) => ({
    description,
    content: { 'application/json': { schema: ErrorEnvelope } },
  });
  const ValidationError = errorResponse('The request did not satisfy the contract.');
  const GuardError = errorResponse('`FORBIDDEN`, `MEMBERSHIP_PENDING`, or `MEMBERSHIP_REJECTED`.');
  const NotFound = errorResponse('`NOT_FOUND`: no such row **in this organization**.');
  const NoSession = errorResponse('`SESSION_EXPIRED`: sign in again.');

  // ---------------------------------------------------------------------------
  // Properties
  // ---------------------------------------------------------------------------

  registry.registerPath({
    method: 'get',
    path: '/api/v1/organizations/{organizationId}/properties',
    tags: ['Properties'],
    summary: 'List properties',
    description:
      'Newest first, keyset-paginated: `nextCursor` encodes the sort key of the last row, so a property created between two page fetches cannot push a row past the reader. `q` searches name, code, and city. `includeDeleted=true` needs `property.manage` and is refused with `403` rather than silently filtered — a filtered list is how a manager concludes nothing was ever deleted.',
    security: [{ sessionCookie: [] }],
    request: { params: PropertyPathParams.omit({ propertyId: true }), query: PropertyListQuery },
    responses: {
      200: {
        description: 'One page of properties.',
        content: { 'application/json': { schema: PropertyListResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/properties',
    tags: ['Properties'],
    summary: 'Create a property',
    description:
      'Requires `property.manage`. `code` is unique per tenant **among live rows**, so the code of a soft-deleted property is free to reuse. A duplicate answers `409 CONFLICT` with the offending field in `details`.',
    security: [{ sessionCookie: [] }],
    request: {
      params: PropertyPathParams.omit({ propertyId: true }),
      body: { content: { 'application/json': { schema: CreatePropertyRequest } } },
    },
    responses: {
      201: {
        description: 'The property exists.',
        content: { 'application/json': { schema: PropertySummary } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      409: errorResponse('`CONFLICT`: the code is already used by a live property.'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/organizations/{organizationId}/properties/{propertyId}',
    tags: ['Properties'],
    summary: 'One property with its buildings',
    description:
      'Buildings are ordered by name and carry `unitCount`, which excludes soft-deleted units. A property in another tenant is `404`, never `403`: distinguishing the two would confirm that the property exists.',
    security: [{ sessionCookie: [] }],
    request: { params: PropertyPathParams },
    responses: {
      200: {
        description: 'The property and its buildings.',
        content: { 'application/json': { schema: PropertyDetailResponse } },
      },
      400: ValidationError,
      401: NoSession,
      404: NotFound,
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/v1/organizations/{organizationId}/properties/{propertyId}',
    tags: ['Properties'],
    summary: 'Update a property',
    description:
      'Requires `property.manage`. At least one field must be present; `address` and `city` accept `null` to clear them. Renaming the code is allowed and subject to the same live-uniqueness rule.',
    security: [{ sessionCookie: [] }],
    request: {
      params: PropertyPathParams,
      body: { content: { 'application/json': { schema: UpdatePropertyRequest } } },
    },
    responses: {
      200: {
        description: 'The updated property.',
        content: { 'application/json': { schema: PropertySummary } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: NotFound,
      409: errorResponse('`CONFLICT`: the code is already used by a live property.'),
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/api/v1/organizations/{organizationId}/properties/{propertyId}',
    tags: ['Properties'],
    summary: 'Soft-delete a property',
    description:
      'Requires `property.manage`. Sets `deleted_at`; nothing underneath is deleted, so requests filed against the units keep resolving, and the property’s code returns to the pool (edgeCases E36, E31).',
    security: [{ sessionCookie: [] }],
    request: { params: PropertyPathParams },
    responses: {
      204: { description: 'The property is hidden from live lists.' },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: errorResponse('`NOT_FOUND`: no such live property in this organization.'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/properties/{propertyId}/restore',
    tags: ['Properties'],
    summary: 'Restore a soft-deleted property',
    description:
      'Requires `property.manage`. Refused with `409 RESTORE_CONFLICT` when another live property took the code while this one was deleted; `details[0].path` names the field to change (edgeCases E98). Restoring a property that is not deleted answers `409 CONFLICT`.',
    security: [{ sessionCookie: [] }],
    request: { params: PropertyPathParams },
    responses: {
      200: {
        description: 'The property is live again.',
        content: { 'application/json': { schema: RestorePropertyResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: NotFound,
      409: errorResponse('`RESTORE_CONFLICT` or `CONFLICT`.'),
    },
  });

  // ---------------------------------------------------------------------------
  // Buildings
  // ---------------------------------------------------------------------------

  registry.registerPath({
    method: 'get',
    path: '/api/v1/organizations/{organizationId}/properties/{propertyId}/buildings',
    tags: ['Properties'],
    summary: 'List a property’s buildings',
    description:
      'The same list the property detail returns, on its own route for the screens that only need the tree.',
    security: [{ sessionCookie: [] }],
    request: { params: PropertyPathParams },
    responses: {
      200: {
        description: 'Buildings ordered by name.',
        content: { 'application/json': { schema: z.array(BuildingSummary) } },
      },
      400: ValidationError,
      401: NoSession,
      404: NotFound,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/properties/{propertyId}/buildings',
    tags: ['Properties'],
    summary: 'Add a building',
    description:
      'Requires `property.manage`. Names are unique per property among live rows, so a building can be recreated under a name a deleted one used to hold.',
    security: [{ sessionCookie: [] }],
    request: {
      params: PropertyPathParams,
      body: { content: { 'application/json': { schema: CreateBuildingRequest } } },
    },
    responses: {
      201: {
        description: 'The building exists.',
        content: { 'application/json': { schema: BuildingSummary } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: errorResponse('`NOT_FOUND`: the property does not exist in this organization.'),
      409: errorResponse('`CONFLICT`: a live building in this property already has that name.'),
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/v1/organizations/{organizationId}/buildings/{buildingId}',
    tags: ['Properties'],
    summary: 'Update a building',
    description: 'Requires `property.manage`. `floors` accepts `null` to clear it.',
    security: [{ sessionCookie: [] }],
    request: {
      params: BuildingPathParams,
      body: { content: { 'application/json': { schema: UpdateBuildingRequest } } },
    },
    responses: {
      200: {
        description: 'The updated building, with its live unit count.',
        content: { 'application/json': { schema: BuildingSummary } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: NotFound,
      409: errorResponse('`CONFLICT`: another live building in the property has that name.'),
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/api/v1/organizations/{organizationId}/buildings/{buildingId}',
    tags: ['Properties'],
    summary: 'Soft-delete a building',
    description:
      'Requires `property.manage`. Its units stay visible on the requests that reference them.',
    security: [{ sessionCookie: [] }],
    request: { params: BuildingPathParams },
    responses: {
      204: { description: 'The building is hidden from live lists.' },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: NotFound,
    },
  });

  // ---------------------------------------------------------------------------
  // Units
  // ---------------------------------------------------------------------------

  registry.registerPath({
    method: 'get',
    path: '/api/v1/organizations/{organizationId}/buildings/{buildingId}/units',
    tags: ['Properties'],
    summary: 'List a building’s units',
    description: 'Ordered by floor then label, which is how a caretaker walks the building.',
    security: [{ sessionCookie: [] }],
    request: { params: BuildingPathParams },
    responses: {
      200: {
        description: 'Live units of the building.',
        content: { 'application/json': { schema: BuildingUnitsResponse } },
      },
      400: ValidationError,
      401: NoSession,
      404: NotFound,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/buildings/{buildingId}/units',
    tags: ['Properties'],
    summary: 'Add a unit',
    description:
      'Requires `property.manage`. A unit starts `vacant`; it becomes `occupied` when the first member is linked. Labels are unique per building among live units.',
    security: [{ sessionCookie: [] }],
    request: {
      params: BuildingPathParams,
      body: { content: { 'application/json': { schema: CreateUnitRequest } } },
    },
    responses: {
      201: {
        description: 'The unit exists.',
        content: { 'application/json': { schema: UnitSummary } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: errorResponse('`NOT_FOUND`: the building does not exist in this organization.'),
      409: errorResponse('`CONFLICT`: a live unit in this building already has that label.'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/organizations/{organizationId}/units/{unitId}',
    tags: ['Properties'],
    summary: 'One unit with its people, assets, and context',
    description:
      'The whole context an operator needs in one request: the unit, its property, its building, the members linked to it (named from their account), and its live assets. Members are ordered primary first.',
    security: [{ sessionCookie: [] }],
    request: { params: UnitPathParams },
    responses: {
      200: {
        description: 'The unit and everything around it.',
        content: { 'application/json': { schema: UnitDetailResponse } },
      },
      400: ValidationError,
      401: NoSession,
      404: NotFound,
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/v1/organizations/{organizationId}/units/{unitId}',
    tags: ['Properties'],
    summary: 'Update or move a unit',
    description:
      'Requires `property.manage`. `buildingId` moves the unit to another live building in the same organization; the unit keeps its id, so every historical reference stays valid (edgeCases E32).',
    security: [{ sessionCookie: [] }],
    request: {
      params: UnitPathParams,
      body: { content: { 'application/json': { schema: UpdateUnitRequest } } },
    },
    responses: {
      200: {
        description: 'The updated unit.',
        content: { 'application/json': { schema: UnitSummary } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: NotFound,
      409: errorResponse(
        '`CONFLICT`: the target building already has a live unit with that label.',
      ),
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/api/v1/organizations/{organizationId}/units/{unitId}',
    tags: ['Properties'],
    summary: 'Soft-delete a unit',
    description: 'Requires `property.manage`. Its member links and assets stay for history.',
    security: [{ sessionCookie: [] }],
    request: { params: UnitPathParams },
    responses: {
      204: { description: 'The unit is hidden from live lists.' },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: NotFound,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/units/{unitId}/members',
    tags: ['Properties'],
    summary: 'Link a member to a unit',
    description:
      'Requires `property.manage`. `memberId` is a **membership** id of this organization; a membership from another tenant is `404`, and the composite foreign key refuses it at the database level too. `isPrimary: true` demotes the current primary in the same transaction, and the unit becomes `occupied` (edgeCases E35).',
    security: [{ sessionCookie: [] }],
    request: {
      params: UnitPathParams,
      body: { content: { 'application/json': { schema: AddUnitMemberRequest } } },
    },
    responses: {
      201: {
        description: 'The person is linked to the unit.',
        content: { 'application/json': { schema: UnitMemberSummary } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: errorResponse('`NOT_FOUND`: the unit or the membership is not in this organization.'),
      409: errorResponse('`CONFLICT`: this person is already linked to this unit.'),
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/api/v1/organizations/{organizationId}/units/{unitId}/members/{unitMemberId}',
    tags: ['Properties'],
    summary: 'Unlink a member from a unit',
    description:
      'Requires `property.manage`. Removing the last member returns the unit to `vacant`; the person’s account, membership, and history are untouched.',
    security: [{ sessionCookie: [] }],
    request: { params: UnitMemberPathParams },
    responses: {
      204: { description: 'The link is gone.' },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: NotFound,
    },
  });

  const components = [
    ['PropertySummary', PropertySummary],
    ['PropertyListQuery', PropertyListQuery],
    ['PropertyListResponse', PropertyListResponse],
    ['CreatePropertyRequest', CreatePropertyRequest],
    ['UpdatePropertyRequest', UpdatePropertyRequest],
    ['BuildingSummary', BuildingSummary],
    ['CreateBuildingRequest', CreateBuildingRequest],
    ['UpdateBuildingRequest', UpdateBuildingRequest],
    ['UnitSummary', UnitSummary],
    ['CreateUnitRequest', CreateUnitRequest],
    ['UpdateUnitRequest', UpdateUnitRequest],
    ['UnitMemberSummary', UnitMemberSummary],
    ['AddUnitMemberRequest', AddUnitMemberRequest],
    ['PropertyDetailResponse', PropertyDetailResponse],
    ['BuildingUnitsResponse', BuildingUnitsResponse],
    ['UnitDetailResponse', UnitDetailResponse],
    ['RestorePropertyResponse', RestorePropertyResponse],
    ['PropertyPathParams', PropertyPathParams],
    ['BuildingPathParams', BuildingPathParams],
    ['UnitPathParams', UnitPathParams],
    ['UnitMemberPathParams', UnitMemberPathParams],
  ] as const;

  for (const [name, schema] of components) {
    registry.register(name, schema);
  }
}
