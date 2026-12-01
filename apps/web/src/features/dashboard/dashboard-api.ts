import { api } from '@/lib/http';

/**
 * The operations dashboard (P9-T2).
 *
 * Shapes mirror `packages/contracts/src/reports.ts` by hand, for the same reason every
 * other API module here does: importing the package would ship Zod validators to the
 * browser to describe data the server already validated.
 *
 * The overdue rows are **not** re-declared. They are the same rows the SLA queue
 * renders (`features/sla/sla-api.ts`), and a second shape for the same JSON is how two
 * screens start disagreeing about a clock.
 */

/** The four statuses the dashboard counts; `resolved`/`closed` are not open work. */
export const DASHBOARD_OPEN_STATUSES = [
  'pending',
  'assigned',
  'in_progress',
  'waiting_parts',
] as const;

export type DashboardOpenStatus = (typeof DASHBOARD_OPEN_STATUSES)[number];

export interface DashboardWorkloadRow {
  memberId: string;
  name: string;
  openOrders: number;
}

export interface DashboardTrendPoint {
  /** `YYYY-MM-DD` in the organization's timezone — a day, not an instant. */
  date: string;
  count: number;
}

export interface DashboardMetrics {
  /** When the numbers were true. A cached payload keeps its original timestamp. */
  generatedAt: string;
  openByStatus: Record<DashboardOpenStatus, number>;
  openTotal: number;
  /** Open clocks past an effective response *or* resolution target. */
  overdueSla: number;
  criticalOpen: number;
  unassignedWorkOrders: number;
  workload: DashboardWorkloadRow[];
  /** The last 30 days, oldest first, zero-filled (organization timezone). */
  resolutionTrend: DashboardTrendPoint[];
  resolvedLast7Days: number;
  resolvedLast30Days: number;
}

export const dashboardApi = {
  get: (organizationId: string) =>
    api.get<DashboardMetrics>(`/organizations/${organizationId}/dashboard`),
};
