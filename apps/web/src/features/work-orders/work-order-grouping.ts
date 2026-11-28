import type { WorkOrderStatus, WorkOrderSummary } from './work-orders-api';

/**
 * How a technician's queue is ordered (P6-T5).
 *
 * The plan asks for "due / overdue / in progress". The order below is the one a
 * person actually works in:
 *
 *  - **Overdue** first: a live order whose scheduled time has passed is the one
 *    that costs something if it is missed.
 *  - **In progress** next, including `waiting_parts` — a job someone has started
 *    is the one they will return to.
 *  - **Scheduled** last among live work, then **done** (`completed`/`cancelled`),
 *    which is history rather than a to-do item.
 *
 * Pure and `now`-injected, so the grouping is testable without freezing the clock,
 * and a group never depends on the order the server happened to return rows in.
 */

export type WorkOrderGroupKey = 'overdue' | 'inProgress' | 'scheduled' | 'done';

export type WorkOrderGroup = Record<WorkOrderGroupKey, WorkOrderSummary[]>;

const OPEN_STATUSES: readonly WorkOrderStatus[] = ['assigned', 'in_progress', 'waiting_parts'];

export function isOpen(status: WorkOrderStatus): boolean {
  return OPEN_STATUSES.includes(status);
}

export function isOverdue(order: WorkOrderSummary, now: Date): boolean {
  if (!isOpen(order.status)) return false;
  if (order.scheduledAt === null) return false;
  return new Date(order.scheduledAt).getTime() < now.getTime();
}

export function groupWorkOrders(rows: readonly WorkOrderSummary[], now: Date): WorkOrderGroup {
  const groups: WorkOrderGroup = { overdue: [], inProgress: [], scheduled: [], done: [] };

  for (const order of rows) {
    if (!isOpen(order.status)) {
      groups.done.push(order);
    } else if (isOverdue(order, now)) {
      groups.overdue.push(order);
    } else if (order.status === 'in_progress' || order.status === 'waiting_parts') {
      groups.inProgress.push(order);
    } else {
      groups.scheduled.push(order);
    }
  }

  return groups;
}
