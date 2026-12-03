// Imported first, for its side effect: the `.openapi()` patch must exist before
// any module below registers a schema.
import './extend-zod.js';

import { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';

import { registerAssetPaths } from './paths/assets.js';
import { registerAttachmentPaths } from './paths/attachments.js';
import { registerAuthPaths } from './paths/auth.js';
import { registerBillingPaths } from './paths/billing.js';
import { registerCategoryPaths } from './paths/categories.js';
import { registerInvitationPaths } from './paths/invitations.js';
import { registerNotificationPaths } from './paths/notifications.js';
import { registerOrganizationPaths } from './paths/organizations.js';
import { registerPreventivePaths } from './paths/preventive.js';
import { registerPropertyPaths } from './paths/properties.js';
import { registerRealtimePaths } from './paths/realtime.js';
import { registerReportPaths } from './paths/reports.js';
import { registerRequestPaths } from './paths/requests.js';
import { registerRolePaths } from './paths/roles.js';
import { registerSlaPaths } from './paths/sla.js';
import { registerVendorPaths } from './paths/vendors.js';
import { registerWorkOrderPaths } from './paths/work-orders.js';

/**
 * The OpenAPI registry.
 *
 * Every route registers its schema here, and the served document is generated
 * from this registry — so the documentation cannot drift from the validation.
 * A route that is not registered simply does not appear, which makes a missing
 * entry visible rather than silently wrong.
 */
export const registry = new OpenAPIRegistry();

/** Reusable error envelope, matching what `errorHandler` actually emits. */
export const ErrorEnvelope = registry.register(
  'ErrorEnvelope',
  z
    .object({
      error: z.object({
        code: z.string().openapi({ example: 'VALIDATION_ERROR' }),
        message: z.string().openapi({ example: 'Invalid request' }),
        details: z
          .array(z.object({ path: z.string(), message: z.string() }))
          .optional()
          .openapi({ description: 'Present for validation failures.' }),
        requestId: z
          .string()
          .optional()
          .openapi({ description: 'Correlates the response with the server logs.' }),
      }),
    })
    .openapi('ErrorEnvelope'),
);

export const HealthLiveResponse = registry.register(
  'HealthLiveResponse',
  z.object({ status: z.literal('ok') }).openapi('HealthLiveResponse'),
);

export const HealthReadyResponse = registry.register(
  'HealthReadyResponse',
  z
    .object({
      status: z.enum(['ok', 'unavailable']),
      checks: z.record(z.enum(['ok', 'failed'])),
    })
    .openapi('HealthReadyResponse'),
);

export const EchoRequest = z.object({}).passthrough();
export const EchoResponse = registry.register(
  'EchoResponse',
  z.object({ received: z.unknown() }).openapi('EchoResponse'),
);

/**
 * Session cookie security scheme.
 *
 * The API authenticates with an opaque session id in an HttpOnly cookie rather
 * than a bearer token, so the scheme is declared as `apiKey` in `cookie`. This
 * is what lets Swagger UI send the cookie during an interactive session.
 */
registry.registerComponent('securitySchemes', 'sessionCookie', {
  type: 'apiKey',
  in: 'cookie',
  name: 'ff_session',
  description: 'Opaque server-side session id. Obtain it from POST /api/v1/auth/login.',
});

registry.registerPath({
  method: 'get',
  path: '/health/live',
  tags: ['Health'],
  summary: 'Liveness probe',
  description:
    'Answers whether the process is running. Never touches a dependency, because a liveness failure signals the platform to restart the process.',
  responses: {
    200: {
      description: 'Process is up.',
      content: { 'application/json': { schema: HealthLiveResponse } },
    },
  },
});

registry.registerPath({
  method: 'get',
  path: '/health/ready',
  tags: ['Health'],
  summary: 'Readiness probe',
  description:
    'Answers whether the process can serve traffic. Every registered dependency check runs, and the response names each one.',
  responses: {
    200: {
      description: 'All dependencies are reachable.',
      content: { 'application/json': { schema: HealthReadyResponse } },
    },
    503: {
      description: 'At least one dependency is unreachable.',
      content: { 'application/json': { schema: HealthReadyResponse } },
    },
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/v1/echo',
  tags: ['Diagnostics'],
  summary: 'Echo a JSON body',
  description:
    'Returns the parsed body unchanged. Used to verify transport behaviour (body limits, content type handling) end to end; it stores nothing.',
  request: {
    body: {
      content: { 'application/json': { schema: EchoRequest } },
    },
  },
  responses: {
    200: {
      description: 'The body as received.',
      content: { 'application/json': { schema: EchoResponse } },
    },
    400: {
      description: 'Malformed JSON.',
      content: { 'application/json': { schema: ErrorEnvelope } },
    },
    413: {
      description: 'Body exceeds the 1 MB limit.',
      content: { 'application/json': { schema: ErrorEnvelope } },
    },
  },
});

// Auth paths live in their own module because each carries a paragraph of
// rationale. Registration is invoked here rather than imported for its side
// effects: paths/auth.ts imports this module, so the call has to happen at a
// point where the registry and ErrorEnvelope exist.
registerAuthPaths();
registerOrganizationPaths();
registerPropertyPaths();
registerAssetPaths();
registerCategoryPaths();
registerRequestPaths();
registerWorkOrderPaths();
registerSlaPaths();
registerRolePaths();
registerVendorPaths();
registerInvitationPaths();
registerPreventivePaths();
registerBillingPaths();
registerNotificationPaths();
registerAttachmentPaths();
registerRealtimePaths();
registerReportPaths();
