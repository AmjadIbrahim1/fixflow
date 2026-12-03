import { OpenApiGeneratorV31 } from '@asteasolutions/zod-to-openapi';

import { registry } from './registry.js';

import type { OpenAPIObject } from 'openapi3-ts/oas31';

/** HTTP methods that carry an operation. `parameters` is a path-level member. */
const OPERATION_METHODS = new Set(['get', 'post', 'patch', 'put', 'delete', 'head', 'options']);

/**
 * Derives an `operationId` from the path and method.
 *
 * `openapi-typescript` emits path-keyed types and ignores operation ids, but a
 * *method* generator (`openapi-fetch`, or any SDK generator) names each function
 * after the id — and without one it falls back to something positional and
 * unreadable. Adding 79 hand-written ids would be 79 fresh chances to write the
 * same id twice, which is a document that fails validation months later; the
 * path and method already identify the operation uniquely, so they are the id.
 *
 * `/api/v1/organizations/{organizationId}/members/{membershipId}/approve` with
 * `POST` becomes `postOrganizationsMembersApprove`, which reads correctly in a
 * call site and is stable as long as the route is.
 */
function operationIdFor(method: string, path: string): string {
  const segments = path
    .split('/')
    .filter((segment) => segment.length > 0 && segment !== 'api' && !/^v\d+$/.test(segment))
    // A path parameter contributes the resource it identifies (`{unitId}` →
    // `Unit`), because `postUnitsById` is not more readable than `postUnitsUnit`.
    .map((segment) => {
      const parameter = /^\{(.+)\}$/.exec(segment);
      const word = parameter?.[1] ?? segment;
      return word
        .replace(/Id$/, '')
        .split(/[-_]/)
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join('');
    });

  return `${method}${segments.join('')}`;
}

/**
 * Fills in an `operationId` wherever a registration omitted one.
 *
 * A document without ids still *serves*; it only breaks the moment somebody
 * generates code from it. Doing this centrally means a new path cannot forget,
 * and a path that sets its own id keeps it.
 */
function withOperationIds(document: OpenAPIObject): OpenAPIObject {
  const paths = (document.paths ?? {}) as Record<string, Record<string, unknown>>;

  for (const [path, item] of Object.entries(paths)) {
    for (const [member, value] of Object.entries(item)) {
      if (!OPERATION_METHODS.has(member)) continue;
      if (typeof value !== 'object' || value === null) continue;

      const operation = value as { operationId?: string };
      if (operation.operationId === undefined) {
        operation.operationId = operationIdFor(member, path);
      }
    }
  }
  return document;
}

/**
 * Generates the OpenAPI 3.1 document from the registry.
 *
 * Built on demand rather than cached at module load: the registry is mutable
 * while modules register their paths, and generating lazily means a route added
 * anywhere is documented on the next request without extra wiring.
 */
export function generateOpenApiDocument(baseUrl: string): OpenAPIObject {
  const generator = new OpenApiGeneratorV31(registry.definitions);

  return withOperationIds(
    generator.generateDocument({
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
        {
          name: 'Notifications',
          description:
            'The caller’s own inbox and notification preferences. Preferences are per user, not per organization.',
        },
        {
          name: 'Roles',
          description:
            'Tenant roles and their allow/deny permission matrix. Deny wins; system roles are read-only.',
        },
        {
          name: 'Vendors',
          description:
            'External firms, the work orders they hold, and their quotes. A vendor sees its own jobs and never the resident behind one.',
        },
        {
          name: 'Preventive',
          description:
            'Recurring maintenance schedules. The API writes the plan; the worker turns a due plan into a request and work order.',
        },
        {
          name: 'Billing',
          description:
            'Invoices for completed work orders: draft, issue with a stored PDF snapshot, record payments with an audit trail, and void with a reason. EGP only; no payment gateway.',
        },
      ],
    }),
  );
}
