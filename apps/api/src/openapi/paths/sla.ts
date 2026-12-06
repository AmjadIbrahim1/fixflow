import {
  createSlaPolicyRequestSchema,
  slaPolicyDetailResponseSchema,
  slaPolicyListResponseSchema,
  updateSlaPolicyRequestSchema,
} from '@fixflow/contracts';
import { z } from 'zod';

// Side-effect import: installs `.openapi()` on Zod before the calls below run.
import '../extend-zod.js';
import { ErrorEnvelope, registry } from '../registry-core.js';

/** OpenAPI entries for the SLA engine (P7-T3). */
const SlaPolicyListResponse = slaPolicyListResponseSchema.openapi('SlaPolicyListResponse');
const SlaPolicyDetailResponse = slaPolicyDetailResponseSchema.openapi('SlaPolicyDetailResponse');
const CreateSlaPolicyRequest = createSlaPolicyRequestSchema.openapi('CreateSlaPolicyRequest');
const UpdateSlaPolicyRequest = updateSlaPolicyRequestSchema.openapi('UpdateSlaPolicyRequest');

const OrganizationParams = z
  .object({ organizationId: z.string().uuid() })
  .openapi('SlaOrganizationParams');
const PolicyParams = z
  .object({ organizationId: z.string().uuid(), policyId: z.string().uuid() })
  .openapi('SlaPolicyPathParams');

/**
 * The overdue queue's row shape.
 *
 * Declared here rather than in `@fixflow/contracts` because only this document reads
 * it — the web app imports the service's response type through the generated client,
 * and a schema nobody validates is a schema that goes stale.
 */
const SlaQueueRow = z.object({
  requestId: z.string().uuid(),
  requestCode: z.string(),
  requestTitle: z.string(),
  requestStatus: z.string(),
  requestPriority: z.string(),
  sla: z.object({
    state: z.enum(['met', 'completed', 'breached', 'at_risk', 'on_track']),
    policyVersion: z.number().int(),
    responseDueAt: z.string().datetime(),
    responseMetAt: z.string().datetime().nullable(),
    resolutionDueAt: z.string().datetime(),
    completedAt: z.string().datetime().nullable(),
    pausedAt: z.string().datetime().nullable(),
    pausedTotalSeconds: z.number().int(),
    breachedAt: z.string().datetime().nullable(),
    escalationLevel: z.number().int(),
    responseMissed: z.boolean(),
  }),
});
const SlaQueueResponse = z.object({ data: z.array(SlaQueueRow) }).openapi('SlaQueueResponse');

export function registerSlaPaths(): void {
  const errorResponse = (description: string) => ({
    description,
    content: { 'application/json': { schema: ErrorEnvelope } },
  });
  const ValidationError = errorResponse('The request did not satisfy the contract.');
  const GuardError = errorResponse('`FORBIDDEN`: the caller lacks `sla.manage`.');
  const NotFound = errorResponse('`NOT_FOUND`: no such policy in this organization.');
  const Conflict = errorResponse(
    '`POLICY_EXISTS` or `POLICY_SUPERSEDED`: a scope may have one active policy, and a superseded version cannot be edited.',
  );
  const NoSession = errorResponse('`SESSION_EXPIRED`: sign in again.');

  registry.registerPath({
    method: 'get',
    path: '/api/v1/organizations/{organizationId}/sla/policies',
    tags: ['SLA'],
    summary: 'List SLA policies',
    description:
      'Every version of every policy chain, newest first. Superseded versions stay readable on purpose: an instance that breached under v1 has to keep the numbers it breached, so deleting the old row would erase the evidence.',
    security: [{ sessionCookie: [] }],
    request: { params: OrganizationParams },
    responses: {
      200: {
        description: 'All policies, newest version first.',
        content: { 'application/json': { schema: SlaPolicyListResponse } },
      },
      401: NoSession,
      403: GuardError,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/organizations/{organizationId}/sla/policies/{policyId}',
    tags: ['SLA'],
    summary: 'Read one policy version',
    security: [{ sessionCookie: [] }],
    request: { params: PolicyParams },
    responses: {
      200: {
        description: 'The policy version.',
        content: { 'application/json': { schema: SlaPolicyDetailResponse } },
      },
      401: NoSession,
      403: GuardError,
      404: NotFound,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/sla/policies',
    tags: ['SLA'],
    summary: 'Create a policy',
    description:
      'Creates version 1 of a chain. One active policy per scope: `categoryId: null` is the organization default, a category id narrows it. A second active policy for the same scope answers `409 POLICY_EXISTS`.',
    security: [{ sessionCookie: [] }],
    request: {
      params: OrganizationParams,
      body: { content: { 'application/json': { schema: CreateSlaPolicyRequest } } },
    },
    responses: {
      201: {
        description: 'The created policy.',
        content: { 'application/json': { schema: SlaPolicyDetailResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      409: Conflict,
      422: ValidationError,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/sla/policies/{policyId}/versions',
    tags: ['SLA'],
    summary: 'Create the next version of a policy',
    description:
      'Editing a policy never updates a row: it deactivates the current version and inserts the next one pointing back at it. Requests already running keep the version they started under, so a mid-flight edit cannot retroactively breach or un-breach anything. The edit is a `POST` rather than a `PATCH` because it creates a row, and a client that retries a `PATCH` after a timeout would otherwise mint a second version.',
    security: [{ sessionCookie: [] }],
    request: {
      params: PolicyParams,
      body: { content: { 'application/json': { schema: UpdateSlaPolicyRequest } } },
    },
    responses: {
      201: {
        description: 'The new active version.',
        content: { 'application/json': { schema: SlaPolicyDetailResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: NotFound,
      409: Conflict,
      422: ValidationError,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/organizations/{organizationId}/sla/overdue',
    tags: ['SLA'],
    summary: 'The overdue queue',
    description:
      'Open clocks whose next check has come due, most urgent first. A dispatcher view: it lists other people’s requests, so it needs `request.view_all`. Rendered from the same `next_check_at` the escalation scan reads, which is why the queue and the notifications cannot disagree about what is late.',
    security: [{ sessionCookie: [] }],
    request: { params: OrganizationParams },
    responses: {
      200: {
        description: 'Requests whose SLA needs attention.',
        content: { 'application/json': { schema: SlaQueueResponse } },
      },
      401: NoSession,
      403: GuardError,
    },
  });
}
