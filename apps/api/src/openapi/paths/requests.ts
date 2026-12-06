import {
  activityEventListResponseSchema,
  activityEventSchema,
  addCommentRequestSchema,
  cancelRequestRequestSchema,
  createRequestRequestSchema,
  feedQuerySchema,
  reopenRequestRequestSchema,
  relatedRequestRequestSchema,
  requestCommentListResponseSchema,
  requestCommentSchema,
  requestDetailResponseSchema,
  requestListQuerySchema,
  requestListResponseSchema,
  requestPrioritySchema,
  requestStatusSchema,
  requestSummarySchema,
  updateRequestRequestSchema,
  updateRequestStatusRequestSchema,
} from '@fixflow/contracts';
import { z } from 'zod';

// Side-effect import: installs `.openapi()` on Zod before the calls below run.
import '../extend-zod.js';
import { ErrorEnvelope, registry } from '../registry-core.js';

/** OpenAPI entries for maintenance requests (P5-T3). */
const RequestSummary = requestSummarySchema.openapi('RequestSummary');
const RequestDetailResponse = requestDetailResponseSchema.openapi('RequestDetailResponse');
const RequestListQuery = requestListQuerySchema.openapi('RequestListQuery');
const RequestListResponse = requestListResponseSchema.openapi('RequestListResponse');
const CreateRequestRequest = createRequestRequestSchema.openapi('CreateRequestRequest');
const UpdateRequestRequest = updateRequestRequestSchema.openapi('UpdateRequestRequest');
const CancelRequestRequest = cancelRequestRequestSchema.openapi('CancelRequestRequest');
const ReopenRequestRequest = reopenRequestRequestSchema.openapi('ReopenRequestRequest');
const RelatedRequestRequest = relatedRequestRequestSchema.openapi('RelatedRequestRequest');
const UpdateRequestStatusRequest = updateRequestStatusRequestSchema.openapi(
  'UpdateRequestStatusRequest',
);
const RequestStatus = requestStatusSchema.openapi('RequestStatus');
const RequestPriority = requestPrioritySchema.openapi('RequestPriority');
const RequestComment = requestCommentSchema.openapi('RequestComment');
const RequestCommentListResponse = requestCommentListResponseSchema.openapi(
  'RequestCommentListResponse',
);
const AddCommentRequest = addCommentRequestSchema.openapi('AddCommentRequest');
const ActivityEvent = activityEventSchema.openapi('ActivityEvent');
const ActivityEventListResponse = activityEventListResponseSchema.openapi(
  'ActivityEventListResponse',
);
const FeedQuery = feedQuerySchema.openapi('FeedQuery');
const RequestPathParams = z
  .object({ organizationId: z.string().uuid(), requestId: z.string().uuid() })
  .openapi('RequestPathParams');

export function registerRequestPaths(): void {
  const errorResponse = (description: string) => ({
    description,
    content: { 'application/json': { schema: ErrorEnvelope } },
  });
  const ValidationError = errorResponse('The request did not satisfy the contract.');
  const GuardError = errorResponse('`FORBIDDEN`, `MEMBERSHIP_PENDING`, or `MEMBERSHIP_REJECTED`.');
  const NotFound = errorResponse(
    '`NOT_FOUND`: no such request **that this caller may see** — a resident’s id for somebody else’s request answers 404, not 403.',
  );
  const NoSession = errorResponse('`SESSION_EXPIRED`: sign in again.');

  registry.registerPath({
    method: 'get',
    path: '/api/v1/organizations/{organizationId}/maintenance-requests',
    tags: ['Requests'],
    summary: 'List requests',
    description:
      'Newest first, keyset-paginated. **Visibility follows permission, not the query string**: a caller with `request.view_all` sees the tenant’s queue and may filter by `requesterId`; every other caller sees only their own requests and cannot widen that with any parameter. `mine=true` narrows a manager to their own rows. Filters: status, priority, category, unit, property, requester, `from`/`to` (inclusive, ISO-8601), and `q` over code/title/description.',
    security: [{ sessionCookie: [] }],
    request: {
      params: RequestPathParams.omit({ requestId: true }),
      query: RequestListQuery,
    },
    responses: {
      200: {
        description: 'One page of requests.',
        content: { 'application/json': { schema: RequestListResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/maintenance-requests',
    tags: ['Requests'],
    summary: 'Raise a request',
    description:
      'Requires `request.create`. The code (`REQ-000123`) is allocated per tenant inside the transaction and never reused. `unitId` must be a live unit **inside** `propertyId`, and `assetId` must be an asset of the same property; both are `404` when they are outside the tenant. Emergency requests may omit the category — staff triage it later (edgeCases Q40). Creating is limited to **five requests a minute per member** (edge Q39): the sixth answers `429 RATE_LIMITED`.',
    security: [{ sessionCookie: [] }],
    request: {
      params: RequestPathParams.omit({ requestId: true }),
      body: { content: { 'application/json': { schema: CreateRequestRequest } } },
    },
    responses: {
      201: {
        description: 'The request exists, with its first timeline event.',
        content: { 'application/json': { schema: RequestDetailResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: errorResponse(
        '`NOT_FOUND`: the property, unit, category, or asset is not in this organization.',
      ),
      429: errorResponse('`RATE_LIMITED`: more than five requests in a minute for this member.'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/organizations/{organizationId}/maintenance-requests/{requestId}',
    tags: ['Requests'],
    summary: 'One request with its related links',
    description:
      'Includes the description and the requests linked as "the same problem" (edgeCases Q38). The link is stored once and read from both sides, so relating A to B also shows A on B.',
    security: [{ sessionCookie: [] }],
    request: { params: RequestPathParams },
    responses: {
      200: {
        description: 'The request.',
        content: { 'application/json': { schema: RequestDetailResponse } },
      },
      400: ValidationError,
      401: NoSession,
      404: NotFound,
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/v1/organizations/{organizationId}/maintenance-requests/{requestId}',
    tags: ['Requests'],
    summary: 'Edit a request',
    description:
      'Edits stop once the work is settled: a resolved, closed, rejected, or cancelled request answers `409 ILLEGAL_TRANSITION` (edgeCases Q41). A changed field is recorded in the timeline as before/after, and a PATCH that changes nothing writes nothing. Sending `version` enables optimistic locking — a stale value answers `409 STALE_VERSION` (edge Q49).',
    security: [{ sessionCookie: [] }],
    request: {
      params: RequestPathParams,
      body: { content: { 'application/json': { schema: UpdateRequestRequest } } },
    },
    responses: {
      200: {
        description: 'The updated request.',
        content: { 'application/json': { schema: RequestDetailResponse } },
      },
      400: ValidationError,
      401: NoSession,
      404: NotFound,
      409: errorResponse('`ILLEGAL_TRANSITION` (settled) or `STALE_VERSION` (concurrent edit).'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/maintenance-requests/{requestId}/cancel',
    tags: ['Requests'],
    summary: 'Cancel a request',
    description:
      'Requires `request.cancel`. The reason comes from a **fixed vocabulary** — `duplicate`, `no_longer_needed`, `resolved_informally`, `wrong_unit`, `other` — because cancellations have to be countable (Q24); anything else answers `400`. The status machine decides who may cancel: a resident may cancel their own, a technician may not, and a settled request cannot be cancelled.',
    security: [{ sessionCookie: [] }],
    request: {
      params: RequestPathParams,
      body: { content: { 'application/json': { schema: CancelRequestRequest } } },
    },
    responses: {
      200: {
        description: 'The request is cancelled.',
        content: { 'application/json': { schema: RequestDetailResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: NotFound,
      409: errorResponse(
        '`ILLEGAL_TRANSITION`: the request is in a state that cannot be cancelled.',
      ),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/maintenance-requests/{requestId}/reopen',
    tags: ['Requests'],
    summary: 'Reopen a closed request',
    description:
      'Allowed within **seven days of `closed_at`** and always with a reason (edgeCases Q43). The window is measured from the close, not from the last update, so an unrelated edit cannot extend it. Past the window the request stays closed and a new one must be raised; the answer is `409 REOPEN_WINDOW_EXPIRED`. Reopening increments `reopenCount`, which is how chronic problems become visible.',
    security: [{ sessionCookie: [] }],
    request: {
      params: RequestPathParams,
      body: { content: { 'application/json': { schema: ReopenRequestRequest } } },
    },
    responses: {
      200: {
        description: 'The request is back in progress.',
        content: { 'application/json': { schema: RequestDetailResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: NotFound,
      409: errorResponse('`ILLEGAL_TRANSITION` (not closed) or `REOPEN_WINDOW_EXPIRED`.'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/maintenance-requests/{requestId}/status',
    tags: ['Requests'],
    summary: 'Move a request along the status table',
    description:
      'Requires `request.assign`: deciding that work is dispatch. The **status machine** decides whether the move exists for this actor, so `pending → resolved` answers `409 ILLEGAL_TRANSITION` while `pending → assigned` succeeds. `version` is required — the second dispatcher to drag a card loses with `409 STALE_VERSION` instead of overwriting the first. Two moves are deliberately not accepted here: `cancelled` (its own route validates the fixed reason vocabulary) and anything leaving `closed` (that is `reopen`, which owns the seven-day window).',
    security: [{ sessionCookie: [] }],
    request: {
      params: RequestPathParams,
      body: { content: { 'application/json': { schema: UpdateRequestStatusRequest } } },
    },
    responses: {
      200: {
        description: 'The request, in its new state.',
        content: { 'application/json': { schema: RequestDetailResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: NotFound,
      409: errorResponse(
        '`ILLEGAL_TRANSITION` (the move does not exist for this actor, or the request is closed) or `STALE_VERSION`.',
      ),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/maintenance-requests/{requestId}/related',
    tags: ['Requests'],
    summary: 'Link two requests as the same problem',
    description:
      'Neighbours reporting one burst pipe keep their own threads, requesters, and closures — a link, not a merge (edgeCases Q38). Linking twice is a no-op, and a request cannot be related to itself (`400`).',
    security: [{ sessionCookie: [] }],
    request: {
      params: RequestPathParams,
      body: { content: { 'application/json': { schema: RelatedRequestRequest } } },
    },
    responses: {
      200: {
        description: 'The request, with its updated related list.',
        content: { 'application/json': { schema: RequestDetailResponse } },
      },
      400: ValidationError,
      401: NoSession,
      404: NotFound,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/organizations/{organizationId}/maintenance-requests/{requestId}/comments',
    tags: ['Requests'],
    summary: 'The comment thread',
    description:
      'Newest first. **Internal notes are filtered in the query**, not redacted afterwards: a caller without staff authority never selects one, so no template bug can reveal it. Staff authority here means `request.view_all` or `workorder.update_status`; a vendor has neither, which is what keeps internal notes away from an outside contractor (edgeCases Q24, Q78).',
    security: [{ sessionCookie: [] }],
    request: { params: RequestPathParams, query: FeedQuery },
    responses: {
      200: {
        description: 'The comments this caller may read.',
        content: { 'application/json': { schema: RequestCommentListResponse } },
      },
      400: ValidationError,
      401: NoSession,
      404: NotFound,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/maintenance-requests/{requestId}/comments',
    tags: ['Requests'],
    summary: 'Add a comment',
    description:
      'Requires `request.create`, and the request must be one the caller may see. `visibility` defaults to `public`; an `internal` note needs staff authority and is refused with `403` for a resident — the flag exists so staff can discuss the work, not so a requester can whisper to them. Adds exactly one `comment` event to the timeline, carrying the comment id and visibility but never its text.',
    security: [{ sessionCookie: [] }],
    request: {
      params: RequestPathParams,
      body: { content: { 'application/json': { schema: AddCommentRequest } } },
    },
    responses: {
      201: {
        description: 'The comment exists.',
        content: { 'application/json': { schema: RequestComment } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: NotFound,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/organizations/{organizationId}/maintenance-requests/{requestId}/activity',
    tags: ['Requests'],
    summary: 'The timeline',
    description:
      'Newest first, cursor-paginated on `(created_at, id)` so events written in the same millisecond still have a stable order. Events are `created`, `updated` (with before/after), `status_changed` (with the reason), `comment`, and `related`. An internal note’s event is **omitted** for non-staff readers rather than shown as "internal note added": announcing that staff are discussing something the reader cannot see is itself information they should not have.',
    security: [{ sessionCookie: [] }],
    request: { params: RequestPathParams, query: FeedQuery },
    responses: {
      200: {
        description: 'One page of events.',
        content: { 'application/json': { schema: ActivityEventListResponse } },
      },
      400: ValidationError,
      401: NoSession,
      404: NotFound,
    },
  });

  const components = [
    ['RequestSummary', RequestSummary],
    ['RequestDetailResponse', RequestDetailResponse],
    ['RequestListQuery', RequestListQuery],
    ['RequestListResponse', RequestListResponse],
    ['CreateRequestRequest', CreateRequestRequest],
    ['UpdateRequestRequest', UpdateRequestRequest],
    ['CancelRequestRequest', CancelRequestRequest],
    ['ReopenRequestRequest', ReopenRequestRequest],
    ['RelatedRequestRequest', RelatedRequestRequest],
    ['RequestStatus', RequestStatus],
    ['RequestPriority', RequestPriority],
    ['RequestComment', RequestComment],
    ['RequestCommentListResponse', RequestCommentListResponse],
    ['AddCommentRequest', AddCommentRequest],
    ['ActivityEvent', ActivityEvent],
    ['ActivityEventListResponse', ActivityEventListResponse],
    ['FeedQuery', FeedQuery],
    ['RequestPathParams', RequestPathParams],
  ] as const;

  for (const [name, schema] of components) {
    registry.register(name, schema);
  }
}
