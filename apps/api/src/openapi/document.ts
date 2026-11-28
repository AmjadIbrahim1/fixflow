import { OpenApiGeneratorV31 } from '@asteasolutions/zod-to-openapi';

import { registry } from './registry.js';

import type { OpenAPIObject } from 'openapi3-ts/oas31';

/**
 * Generates the OpenAPI 3.1 document from the registry.
 *
 * Built on demand rather than cached at module load: the registry is mutable
 * while modules register their paths, and generating lazily means a route added
 * anywhere is documented on the next request without extra wiring.
 */
export function generateOpenApiDocument(baseUrl: string): OpenAPIObject {
  const generator = new OpenApiGeneratorV31(registry.definitions);

  return generator.generateDocument({
    openapi: '3.1.0',
    info: {
      title: 'FixFlow API',
      version: '1.0.0',
      description: [
        'Maintenance operations API.',
        '',
        'All routes are versioned under `/api/v1`. Authentication uses an opaque',
        'session id in the `ff_session` HttpOnly cookie; the tenant is resolved',
        'from that session server-side and is never accepted from the request body.',
        '',
        'Errors always use the `ErrorEnvelope` shape and carry a stable `code`.',
      ].join('\n'),
    },
    servers: [{ url: baseUrl, description: 'Current deployment' }],
    tags: [
      { name: 'Health', description: 'Liveness and readiness probes.' },
      { name: 'Diagnostics', description: 'Transport-level verification routes.' },
      {
        name: 'Properties',
        description: 'Properties, buildings, units, and the people linked to them.',
      },
      { name: 'Assets', description: 'Maintained equipment attached to a property or a unit.' },
      {
        name: 'Categories',
        description: 'The maintenance category tree a request is filed under.',
      },
      {
        name: 'Requests',
        description: 'Maintenance requests: raise, triage, edit, cancel, reopen.',
      },
      {
        name: 'Work Orders',
        description: 'Dispatch, assign, and execute the jobs carved out of a request.',
      },
    ],
  });
}
