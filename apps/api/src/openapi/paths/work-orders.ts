import {
  assignWorkOrderRequestSchema,
  autoAssignWorkOrderResponseSchema,
  createWorkLogRequestSchema,
  createWorkOrderRequestSchema,
  createWorkOrderTaskRequestSchema,
  unassignWorkOrderRequestSchema,
  updateWorkOrderRequestSchema,
  updateWorkOrderTaskRequestSchema,
  workOrderAssignmentResponseSchema,
  workOrderDetailResponseSchema,
  workOrderListQuerySchema,
  workOrderListResponseSchema,
  workOrderStatusRequestSchema,
} from '@fixflow/contracts';
import { z } from 'zod';

// Side-effect import: installs `.openapi()` on Zod before the calls below run.
import '../extend-zod.js';
import { ErrorEnvelope, registry } from '../registry-core.js';

/** OpenAPI entries for work orders (P6-T3). */
const WorkOrderSummary = workOrderListResponseSchema.shape.data.element;
const WorkOrderAssignmentResponse = workOrderAssignmentResponseSchema.openapi(
  'WorkOrderAssignmentResponse',
);
const AutoAssignWorkOrderResponse = autoAssignWorkOrderResponseSchema.openapi(
  'AutoAssignWorkOrderResponse',
);
const WorkOrderListQuery = workOrderListQuerySchema.openapi('WorkOrderListQuery');
const WorkOrderListResponse = workOrderListResponseSchema.openapi('WorkOrderListResponse');
const WorkOrderDetailResponse = workOrderDetailResponseSchema.openapi('WorkOrderDetailResponse');
const CreateWorkOrderRequest = createWorkOrderRequestSchema.openapi('CreateWorkOrderRequest');
const UpdateWorkOrderRequest = updateWorkOrderRequestSchema.openapi('UpdateWorkOrderRequest');
const AssignWorkOrderRequest = assignWorkOrderRequestSchema.openapi('AssignWorkOrderRequest');
const UnassignWorkOrderRequest = unassignWorkOrderRequestSchema.openapi('UnassignWorkOrderRequest');
const WorkOrderStatusRequest = workOrderStatusRequestSchema.openapi('WorkOrderStatusRequest');
const CreateWorkOrderTaskRequest = createWorkOrderTaskRequestSchema.openapi(
  'CreateWorkOrderTaskRequest',
);
const UpdateWorkOrderTaskRequest = updateWorkOrderTaskRequestSchema.openapi(
  'UpdateWorkOrderTaskRequest',
);
const CreateWorkLogRequest = createWorkLogRequestSchema.openapi('CreateWorkLogRequest');

const OrganizationParams = z
  .object({ organizationId: z.string().uuid() })
  .openapi('WorkOrderOrganizationParams');
const OrderParams = z
  .object({ organizationId: z.string().uuid(), workOrderId: z.string().uuid() })
  .openapi('WorkOrderPathParams');
const RequestParams = z
  .object({ organizationId: z.string().uuid(), requestId: z.string().uuid() })
  .openapi('WorkOrderRequestPathParams');

export function registerWorkOrderPaths(): void {
  const errorResponse = (description: string) => ({
    description,
    content: { 'application/json': { schema: ErrorEnvelope } },
  });
  const ValidationError = errorResponse('The request did not satisfy the contract.');
  const GuardError = errorResponse('`FORBIDDEN`: the caller lacks the required capability.');
  const NotFound = errorResponse(
    '`NOT_FOUND`: no such work order **that this caller may see** — a technician who is not assigned answers 404, not 403.',
  );
  const NoSession = errorResponse('`SESSION_EXPIRED`: sign in again.');

  registry.registerPath({
    method: 'get',
    path: '/api/v1/organizations/{organizationId}/work-orders',
    tags: ['Work Orders'],
    summary: 'List work orders',
    description:
      'Newest first, keyset-paginated. A dispatcher (`request.assign` or `request.view_all`) sees the tenant board and may ask for the `unassigned` queue; everybody else sees only orders they hold a live assignment on, whatever the query string says. `mine=true` narrows a dispatcher to their own assignments.',
    security: [{ sessionCookie: [] }],
    request: { params: OrganizationParams, query: WorkOrderListQuery },
    responses: {
      200: {
        description: 'One page of work orders.',
        content: { 'application/json': { schema: WorkOrderListResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/organizations/{organizationId}/me/work-orders',
    tags: ['Work Orders'],
    summary: 'My work orders',
    description:
      'The technician’s own queue: orders with a live assignment to the caller. Same filters and pagination as the board, but `mine` is implied and cannot be turned off — this is the “what do I do next?” screen.',
    security: [{ sessionCookie: [] }],
    request: { params: OrganizationParams, query: WorkOrderListQuery },
    responses: {
      200: {
        description: 'One page of the caller’s work orders.',
        content: { 'application/json': { schema: WorkOrderListResponse } },
      },
      400: ValidationError,
      401: NoSession,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/maintenance-requests/{requestId}/work-orders',
    tags: ['Work Orders'],
    summary: 'Create a work order on a request',
    description:
      'Requires `request.assign`. A request may have several work orders (Q21): each is its own job with its own checklist, assignment, and completion. The request’s status is derived from them (P6-T2), so this route does not accept a status. A resolved, closed, rejected, or cancelled request answers `409 ILLEGAL_TRANSITION`.',
    security: [{ sessionCookie: [] }],
    request: {
      params: RequestParams,
      body: { content: { 'application/json': { schema: CreateWorkOrderRequest } } },
    },
    responses: {
      201: {
        description: 'The work order exists, with its checklist in order.',
        content: { 'application/json': { schema: WorkOrderDetailResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: errorResponse('`NOT_FOUND`: the request is not in this organization.'),
      409: errorResponse('`ILLEGAL_TRANSITION`: the request is settled and cannot receive work.'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/organizations/{organizationId}/work-orders/{workOrderId}',
    tags: ['Work Orders'],
    summary: 'One work order with its context',
    description:
      'Returns the order with its live assignments, checklist, work logs, and the parent request’s context (code, description, priority, requester). The context is included so a technician can do the job without access to the request queue.',
    security: [{ sessionCookie: [] }],
    request: { params: OrderParams },
    responses: {
      200: {
        description: 'The work order and its request context.',
        content: { 'application/json': { schema: WorkOrderDetailResponse } },
      },
      401: NoSession,
      404: NotFound,
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/v1/organizations/{organizationId}/work-orders/{workOrderId}',
    tags: ['Work Orders'],
    summary: 'Reschedule or retitle a work order',
    description:
      'Requires `request.assign`. **Optimistic locking** (edge Q49): `version` is mandatory and a stale value answers `409 STALE_VERSION` with the current version in `details[0].message`, so two managers rescheduling the same job cannot silently overwrite each other. A completed or cancelled order is frozen.',
    security: [{ sessionCookie: [] }],
    request: {
      params: OrderParams,
      body: { content: { 'application/json': { schema: UpdateWorkOrderRequest } } },
    },
    responses: {
      200: {
        description: 'The updated work order.',
        content: { 'application/json': { schema: WorkOrderDetailResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: NotFound,
      409: errorResponse('`STALE_VERSION` or `ILLEGAL_TRANSITION`.'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/work-orders/{workOrderId}/assign',
    tags: ['Work Orders'],
    summary: 'Assign a lead or helper',
    description:
      'Requires `request.assign`. A “team” is assignment rows with `role` lead/helper (R5). A technician marked `unavailable` still gets assigned, with `warnings: ["TECHNICIAN_UNAVAILABLE"]` (edge Q50). The tenant’s open-order cap (setting `maxOpenWorkOrdersPerTechnician`, default 10) answers `409 CAPACITY_EXCEEDED` unless the caller sends `overrideCapacity: true` (edge Q52).',
    security: [{ sessionCookie: [] }],
    request: {
      params: OrderParams,
      body: { content: { 'application/json': { schema: AssignWorkOrderRequest } } },
    },
    responses: {
      200: {
        description: 'The assignment exists; `warnings` carries non-blocking notes.',
        content: { 'application/json': { schema: WorkOrderAssignmentResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: errorResponse('`NOT_FOUND`: the order or the member is not in this organization.'),
      409: errorResponse('`CAPACITY_EXCEEDED` or `ILLEGAL_TRANSITION`.'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/work-orders/{workOrderId}/unassign',
    tags: ['Work Orders'],
    summary: 'Remove an assignee',
    description:
      'Requires `request.assign`. Sets `unassigned_at` on the live assignment instead of deleting it, so the history keeps both the assignment and its end (R5).',
    security: [{ sessionCookie: [] }],
    request: {
      params: OrderParams,
      body: { content: { 'application/json': { schema: UnassignWorkOrderRequest } } },
    },
    responses: {
      200: {
        description: 'The remaining assignments.',
        content: { 'application/json': { schema: WorkOrderDetailResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: NotFound,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/work-orders/{workOrderId}/auto-assign',
    tags: ['Work Orders'],
    summary: 'Staff the order with the best eligible technician',
    description:
      'Requires `request.assign`. Eligibility: available, holds `workorder.update_status`, and under the tenant cap. Ranking: least open orders, then same-property affinity, then the lowest member id, so the same board produces the same answer. **No candidate is a successful answer**: the order stays in the unassigned queue and a `work_order_auto_assign_failed` event records why (the dispatcher notification is P8). An org may set `settings.autoAssignWorkOrders` to apply this on creation.',
    security: [{ sessionCookie: [] }],
    request: { params: OrderParams },
    responses: {
      200: {
        description: 'The order and who it went to (`null` when nobody was eligible).',
        content: { 'application/json': { schema: AutoAssignWorkOrderResponse } },
      },
      401: NoSession,
      403: GuardError,
      404: NotFound,
      409: errorResponse('`ILLEGAL_TRANSITION`: the order is settled.'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/work-orders/{workOrderId}/status',
    tags: ['Work Orders'],
    summary: 'Move a work order through its lifecycle',
    description:
      'Requires `workorder.update_status`. Legal edges: assigned → in_progress | cancelled; in_progress → waiting_parts | completed | cancelled; waiting_parts → in_progress | completed | cancelled. Cancelling is a dispatcher action; every other move is available to a live assignee. When the derived request status changes, the request is updated and a `status_changed` event is appended (P6-T2).',
    security: [{ sessionCookie: [] }],
    request: {
      params: OrderParams,
      body: { content: { 'application/json': { schema: WorkOrderStatusRequest } } },
    },
    responses: {
      200: {
        description: 'The work order and the request after re-aggregation.',
        content: { 'application/json': { schema: WorkOrderDetailResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: NotFound,
      409: errorResponse('`ILLEGAL_TRANSITION`.'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/work-orders/{workOrderId}/tasks',
    tags: ['Work Orders'],
    summary: 'Add a checklist line',
    description:
      'Requires `workorder.update_status`. Appends at the end unless `position` is given; positions are unique per order, so the list is total.',
    security: [{ sessionCookie: [] }],
    request: {
      params: OrderParams,
      body: { content: { 'application/json': { schema: CreateWorkOrderTaskRequest } } },
    },
    responses: {
      201: {
        description: 'The work order with the new line.',
        content: { 'application/json': { schema: WorkOrderDetailResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: NotFound,
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/v1/organizations/{organizationId}/work-orders/{workOrderId}/tasks/{taskId}',
    tags: ['Work Orders'],
    summary: 'Rename or tick a checklist line',
    description:
      'Requires `workorder.update_status`. Ticking stores **who and when** — a done checkbox with no actor is not evidence (P6-T1’s CHECK also refuses it at the database).',
    security: [{ sessionCookie: [] }],
    request: {
      params: OrderParams.extend({ taskId: z.string().uuid() }),
      body: { content: { 'application/json': { schema: UpdateWorkOrderTaskRequest } } },
    },
    responses: {
      200: {
        description: 'The work order with the updated line.',
        content: { 'application/json': { schema: WorkOrderDetailResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: errorResponse('`NOT_FOUND`: the order or the line.'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/work-orders/{workOrderId}/logs',
    tags: ['Work Orders'],
    summary: 'Record time and notes',
    description:
      'Requires `workorder.log`. `minutes` is 1–1440: a 40-hour entry is a typo that would corrupt every workload sum (P6-T1). The author is the caller’s membership, never a client-supplied id.',
    security: [{ sessionCookie: [] }],
    request: {
      params: OrderParams,
      body: { content: { 'application/json': { schema: CreateWorkLogRequest } } },
    },
    responses: {
      201: {
        description: 'The work order with the new log entry.',
        content: { 'application/json': { schema: WorkOrderDetailResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: NotFound,
    },
  });

  // Registered for component generation: the list element is the summary model.
  // The list element is promoted to a named component for generated clients.
  registry.register('WorkOrderSummary', WorkOrderSummary.openapi('WorkOrderSummary'));
  // Query schemas are referenced from `request.query`, which the generator does
  // not promote to a component on its own.
  registry.register('WorkOrderListQuery', WorkOrderListQuery);
}
