import {
  createPreventiveScheduleRequestSchema,
  preventiveScheduleDetailResponseSchema,
  preventiveScheduleListResponseSchema,
  preventiveScheduleResponseSchema,
  updatePreventiveScheduleRequestSchema,
} from '@fixflow/contracts';
import { z } from 'zod';

// Side-effect import: installs `.openapi()` on Zod before the calls below run.
import '../extend-zod.js';
import { ErrorEnvelope, registry } from '../registry-core.js';

/** OpenAPI entries for preventive maintenance (P10-T5). */
const ScheduleListResponse = preventiveScheduleListResponseSchema.openapi(
  'PreventiveScheduleListResponse',
);
const ScheduleResponse = preventiveScheduleResponseSchema.openapi('PreventiveScheduleResponse');
const ScheduleDetailResponse = preventiveScheduleDetailResponseSchema.openapi(
  'PreventiveScheduleDetailResponse',
);
const CreateScheduleRequest = createPreventiveScheduleRequestSchema.openapi(
  'CreatePreventiveScheduleRequest',
);
const UpdateScheduleRequest = updatePreventiveScheduleRequestSchema.openapi(
  'UpdatePreventiveScheduleRequest',
);

const OrganizationParams = z
  .object({ organizationId: z.string().uuid() })
  .openapi('PreventiveOrganizationParams');
const ScheduleParams = z
  .object({ organizationId: z.string().uuid(), scheduleId: z.string().uuid() })
  .openapi('PreventiveSchedulePathParams');

export function registerPreventivePaths(): void {
  const errorResponse = (description: string) => ({
    description,
    content: { 'application/json': { schema: ErrorEnvelope } },
  });
  const ValidationError = errorResponse('The request did not satisfy the contract.');
  const GuardError = errorResponse('`FORBIDDEN`: the caller lacks `preventive.manage`.');
  const NotFound = errorResponse('`NOT_FOUND`: no such schedule in this tenant.');
  const NoSession = errorResponse('`SESSION_EXPIRED`: sign in again.');

  registry.registerPath({
    method: 'get',
    path: '/api/v1/organizations/{organizationId}/preventive-schedules',
    tags: ['Preventive'],
    summary: 'List preventive schedules',
    description:
      'Active first, then by next due date, with the property, unit, category and author names resolved and the newest generated cycle attached. Requires `preventive.manage`: the list says which assets are serviced and how often.',
    security: [{ sessionCookie: [] }],
    request: { params: OrganizationParams },
    responses: {
      200: {
        description: 'The schedule list.',
        content: { 'application/json': { schema: ScheduleListResponse } },
      },
      401: NoSession,
      403: GuardError,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/preventive-schedules',
    tags: ['Preventive'],
    summary: 'Create a preventive schedule',
    description:
      'Requires `preventive.manage`. `intervalDays` is 1–365 and `mode` is `fixed_interval` or `from_completion`. `startsAt` sets the first slot; omit it and a fixed interval starts one interval from now, while a `from_completion` schedule is due immediately because the first job is what starts its cadence. `nextRunAt` is `null` only while such a schedule waits for its generated job to finish. A unit must belong to the named property.',
    security: [{ sessionCookie: [] }],
    request: {
      params: OrganizationParams,
      body: { content: { 'application/json': { schema: CreateScheduleRequest } } },
    },
    responses: {
      201: {
        description: 'The schedule as stored.',
        content: { 'application/json': { schema: ScheduleResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: NotFound,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/organizations/{organizationId}/preventive-schedules/{scheduleId}',
    tags: ['Preventive'],
    summary: 'One schedule and its cycles',
    description:
      'Requires `preventive.manage`. The response carries the newest twenty generated cycles, each with the request and work order it produced — which is how a planner answers "did it actually fire?" without reading the queue.',
    security: [{ sessionCookie: [] }],
    request: { params: ScheduleParams },
    responses: {
      200: {
        description: 'The schedule and its runs.',
        content: { 'application/json': { schema: ScheduleDetailResponse } },
      },
      401: NoSession,
      403: GuardError,
      404: NotFound,
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/v1/organizations/{organizationId}/preventive-schedules/{scheduleId}',
    tags: ['Preventive'],
    summary: 'Edit, pause or resume a schedule',
    description:
      'Requires `preventive.manage`. `version` is required (optimistic locking; a stale value answers `409 STALE_VERSION`). Changing `intervalDays` or `mode` recomputes the next slot from now — the old slot belonged to a plan that no longer exists. `isActive: false` stops generation and keeps the slot, so resuming does not push the work out by an interval.',
    security: [{ sessionCookie: [] }],
    request: {
      params: ScheduleParams,
      body: { content: { 'application/json': { schema: UpdateScheduleRequest } } },
    },
    responses: {
      200: {
        description: 'The schedule as updated.',
        content: { 'application/json': { schema: ScheduleResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: NotFound,
      409: errorResponse('`STALE_VERSION`: somebody else edited this schedule.'),
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/api/v1/organizations/{organizationId}/preventive-schedules/{scheduleId}',
    tags: ['Preventive'],
    summary: 'Remove a schedule',
    description:
      'Requires `preventive.manage`. Soft delete: the generated requests and their work orders stay, because they are real work with a timeline, and the schedule is the answer to where they came from.',
    security: [{ sessionCookie: [] }],
    request: { params: ScheduleParams },
    responses: {
      204: { description: 'Removed.' },
      401: NoSession,
      403: GuardError,
      404: NotFound,
    },
  });
}
