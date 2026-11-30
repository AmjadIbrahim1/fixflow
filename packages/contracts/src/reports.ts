import { z } from 'zod';

/**
 * The operations dashboard (P9-T1).
 *
 * One response carries every number the first screen shows, because a dashboard
 * that needs six requests is six chances to show six different snapshots of the
 * same moment. The service computes all of it in one statement.
 *
 * `openByStatus` is a closed object rather than a record: the four open statuses
 * are a product decision (R9), and a record would let a typo add a fifth key the
 * UI silently ignores.
 */
export const dashboardOpenStatuses = [
  'pending',
  'assigned',
  'in_progress',
  'waiting_parts',
] as const;

export type DashboardOpenStatus = (typeof dashboardOpenStatuses)[number];

export const dashboardOpenByStatusSchema = z.object({
  pending: z.number().int().nonnegative(),
  assigned: z.number().int().nonnegative(),
  in_progress: z.number().int().nonnegative(),
  waiting_parts: z.number().int().nonnegative(),
});

/** One technician's live load. Only members with at least one open order appear. */
export const dashboardWorkloadRowSchema = z.object({
  memberId: z.string().uuid(),
  name: z.string(),
  openOrders: z.number().int().nonnegative(),
});

/**
 * One calendar day in the organization's timezone.
 *
 * `date` is a plain `YYYY-MM-DD` because it is a day, not an instant; parsing it as
 * a timestamp is how a report gets yesterday's bucket at 23:00 local time.
 */
export const dashboardTrendPointSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  count: z.number().int().nonnegative(),
});

export const dashboardMetricsSchema = z.object({
  /** When the numbers were computed; a cached copy keeps its original timestamp. */
  generatedAt: z.string().datetime(),
  openByStatus: dashboardOpenByStatusSchema,
  openTotal: z.number().int().nonnegative(),
  /**
   * Open clocks past an effective target — the response promise unanswered, or the
   * resolution promise late. A paused clock is not late.
   */
  overdueSla: z.number().int().nonnegative(),
  /** Open requests whose stored priority is `critical`. */
  criticalOpen: z.number().int().nonnegative(),
  /** Live work orders with nobody assigned to them. */
  unassignedWorkOrders: z.number().int().nonnegative(),
  /** Busiest first, then by name so the order is total. */
  workload: z.array(dashboardWorkloadRowSchema),
  /**
   * The last 30 days in the organization's timezone, oldest first, zero-filled.
   * Seven-day callers read the tail; the payload stays one shape.
   */
  resolutionTrend: z.array(dashboardTrendPointSchema),
  /** Distinct requests whose timeline recorded a resolution inside the window. */
  resolvedLast7Days: z.number().int().nonnegative(),
  resolvedLast30Days: z.number().int().nonnegative(),
});

export type DashboardMetrics = z.infer<typeof dashboardMetricsSchema>;
