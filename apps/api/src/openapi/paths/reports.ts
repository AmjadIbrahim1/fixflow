import { dashboardMetricsSchema } from '@fixflow/contracts';
import { z } from 'zod';

// Side-effect import: installs `.openapi()` on Zod before the calls below run.
import '../extend-zod.js';
import { ErrorEnvelope, registry } from '../registry.js';

/** OpenAPI entry for the operations dashboard (P9-T1). */
const DashboardMetricsResponse = dashboardMetricsSchema.openapi('DashboardMetricsResponse');
const DashboardOrganizationParams = z
  .object({ organizationId: z.string().uuid() })
  .openapi('DashboardOrganizationParams');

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
}
