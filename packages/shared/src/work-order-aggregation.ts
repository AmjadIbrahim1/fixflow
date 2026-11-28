import type { RequestStatus } from './request-status.js';

/**
 * How a request's status follows its work orders (P6-T2).
 *
 * A request can be split into several work orders (Q21), and while it has any, its
 * status is **derived** rather than set by hand: two rows kept in step by a person
 * drift, and the drift shows up as a request that says "in progress" while every
 * work order is finished.
 *
 * The precedence below is a product decision, not an accident of ordering:
 *
 *  - **Waiting for parts outranks in progress.** A request with one blocked work
 *    order is blocked, even while another part of the job is still moving: the
 *    blocked fact is the one somebody can act on.
 *  - **Resolved means every live work order is completed.** "Most of it" is not
 *    resolved.
 *  - **Cancelled work orders are ignored**, and a request whose only work orders
 *    were cancelled is treated as having none — it goes back to being triaged by a
 *    person rather than being reported as resolved by arithmetic.
 *  - **No work orders returns `null`**: nothing to derive, so the request keeps the
 *    status triage gave it (which may be `pending`, `rejected`, or anything else a
 *    human decided).
 */

export const WORK_ORDER_STATUSES = [
  'assigned',
  'in_progress',
  'waiting_parts',
  'completed',
  'cancelled',
] as const;

export type WorkOrderStatus = (typeof WORK_ORDER_STATUSES)[number];

export interface WorkOrderStatusRow {
  status: WorkOrderStatus;
}

/**
 * The request status implied by these work orders, or `null` when nothing is
 * implied.
 *
 * `null` is not "no change to nothing" — it is the explicit answer "this input does
 * not decide the request's status", which is what lets the service write nothing
 * instead of writing the same value back.
 */
export function aggregateRequestStatus(
  workOrders: readonly WorkOrderStatusRow[],
): RequestStatus | null {
  const live = workOrders.filter((order) => order.status !== 'cancelled');
  if (live.length === 0) return null;

  if (live.every((order) => order.status === 'completed')) return 'resolved';
  if (live.some((order) => order.status === 'waiting_parts')) return 'waiting_parts';
  if (live.some((order) => order.status === 'in_progress')) return 'in_progress';

  return 'assigned';
}
