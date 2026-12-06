import { dashboardMetricsSchema } from '@fixflow/contracts';
import { z } from 'zod';

// Side-effect import: installs `.openapi()` on Zod before the calls below run.
import '../extend-zod.js';
import { ErrorEnvelope, registry } from '../registry-core.js';

/** OpenAPI entry for the operations dashboard (P9-T1). */
const DashboardMetricsResponse = dashboardMetricsSchema.openapi('DashboardMetricsResponse');
const DashboardOrganizationParams = z
  .object({ organizationId: z.string().uuid() })
  .openapi('DashboardOrganizationParams');

/**
 * The export segment, extension included.
 *
 * `:resource.csv` is not expressible in Express 5's path syntax, so the route takes
 * one segment and parses it; the schema says the same thing a caller needs to know —
 * two resources, two formats — instead of describing an untyped `{file}`.
 */
const ExportFileParams = z
  .object({
    organizationId: z.string().uuid(),
    file: z.enum(['requests.csv', 'work-orders.csv', 'requests.pdf', 'work-orders.pdf']),
  })
  .openapi('ExportFileParams');

const ExportQuery = z
  .object({
    status: z.string().max(40).optional(),
    priority: z.string().max(40).optional(),
    categoryId: z.string().uuid().optional(),
    unitId: z.string().uuid().optional(),
    propertyId: z.string().uuid().optional(),
    requesterId: z.string().uuid().optional(),
    mine: z.enum(['true', 'false']).optional(),
    q: z.string().max(80).optional(),
    from: z.string().datetime().optional(),
    to: z.string().datetime().optional(),
    lang: z.enum(['ar', 'en']).optional(),
  })
  .openapi('ExportQuery');

export function registerReportPaths(): void {
  const errorResponse = (description: string) => ({
    description,
    content: { 'application/json': { schema: ErrorEnvelope } },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/organizations/{organizationId}/dashboard',
    tags: ['Reports'],
    summary: 'Operations dashboard',
    description:
      'One snapshot of the first screen: open requests by status, overdue service levels, critical open work, unassigned orders, per-technician load, and a 30-day resolution trend bucketed in the organization’s timezone. Computed in one statement and cached for 60 seconds, invalidated by request and work-order writes.',
    security: [{ sessionCookie: [] }],
    request: { params: DashboardOrganizationParams },
    responses: {
      200: {
        description: 'The tenant’s current numbers.',
        content: { 'application/json': { schema: DashboardMetricsResponse } },
      },
      401: errorResponse('`SESSION_EXPIRED`: sign in again.'),
      403: errorResponse('`FORBIDDEN`: the caller lacks `report.view`.'),
      404: errorResponse('`NOT_FOUND`: the caller is not a member of this organization.'),
    },
  });

  /**
   * The download route, documented once for both shapes.
   *
   * One path, two media types — that is what the route is: the same rows, chosen by
   * the extension and read by a spreadsheet or a person. The CSV is the whole
   * filtered queue; the PDF is capped and worded (which is why it takes `lang`).
   */
  registry.registerPath({
    method: 'get',
    path: '/api/v1/organizations/{organizationId}/exports/{file}',
    tags: ['Reports'],
    summary: 'Download a report (CSV or PDF)',
    description:
      'Exports the rows the caller may see, filtered the way the queue is. `requests.csv` / `work-orders.csv` is the spreadsheet: every row, UTF-8 with a BOM, formula-leading cells escaped. `requests.pdf` / `work-orders.pdf` is the printable sheet: the same filters, capped at 1 000 rows, laid out right-to-left for `ar` and left-to-right for `en`. A caller without `request.view_all` receives their own rows only.',
    security: [{ sessionCookie: [] }],
    request: { params: ExportFileParams, query: ExportQuery },
    responses: {
      200: {
        description: 'The document.',
        content: {
          'text/csv': { schema: z.string() },
          'application/pdf': {
            schema: z.string().openapi({ format: 'binary', description: 'The report as PDF.' }),
          },
        },
      },
      401: errorResponse('`SESSION_EXPIRED`: sign in again.'),
      404: errorResponse('`NOT_FOUND`: no such document, or the caller is not a member.'),
      413: errorResponse(
        '`EXPORT_TOO_LARGE`: the PDF is capped at 1 000 rows; narrow the filters or take the CSV.',
      ),
      503: errorResponse(
        '`PDF_UNAVAILABLE`: this server has no PDF renderer, or it failed to start.',
      ),
    },
  });
}
