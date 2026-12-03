import type { SlaBadge } from '@/features/sla/sla-api';
import type { QueryValue } from '@/lib/api';

import { api } from '@/lib/http';

/**
 * Work orders, typed once (P6-T5).
 *
 * Shapes mirror `packages/contracts` by hand, for the same reason the requests
 * module does: importing the package would ship the Zod validators to the browser
 * to describe data the server already validated.
 *
 * The technician's queue is `GET /me/work-orders`, not the board with `mine=true`:
 * "what do I do next?" must not depend on a flag a client could forget to send.
 */
export type WorkOrderStatus =
  'assigned' | 'in_progress' | 'waiting_parts' | 'completed' | 'cancelled';

/** The statuses a person may move an order to; `assigned` is where it starts. */
export type WorkOrderStatusAction = 'in_progress' | 'waiting_parts' | 'completed' | 'cancelled';

export type WorkOrderPriority = 'low' | 'medium' | 'high' | 'critical';

export interface WorkOrderAssignment {
  id: string;
  memberId: string;
  memberName: string;
  role: 'lead' | 'helper';
  assignedAt: string;
  respondedAt: string | null;
  unassignedAt: string | null;
}

export interface WorkOrderTask {
  id: string;
  position: number;
  label: string;
  done: boolean;
  doneByMemberId: string | null;
  doneAt: string | null;
}

export interface WorkLog {
  id: string;
  authorMemberId: string;
  authorName: string;
  minutes: number;
  note: string | null;
  createdAt: string;
}

export interface WorkOrderSummary {
  id: string;
  requestId: string;
  requestCode: string;
  requestTitle: string;
  requestPriority: WorkOrderPriority;
  title: string;
  status: WorkOrderStatus;
  scheduledAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  version: number;
  assignmentCount: number;
  taskCount: number;
  tasksDone: number;
  /**
   * The parent request's service level (P7-T5).
   *
   * `null` means "no policy covers this request"; absent means the endpoint did not
   * resolve it — the work-order detail's own payload leaves it out rather than
   * claiming there is no promise.
   */
  sla?: SlaBadge | null;
  createdAt: string;
  updatedAt: string;
}

export interface WorkOrderDetail extends WorkOrderSummary {
  assignments: WorkOrderAssignment[];
  tasks: WorkOrderTask[];
  logs: WorkLog[];
}

/** The report behind the job, so a technician does not have to open the queue. */
export interface WorkOrderRequestContext {
  id: string;
  code: string;
  title: string;
  description: string;
  status: string;
  priority: WorkOrderPriority;
  propertyId: string;
  unitId: string | null;
  requesterName: string;
  /** The promise this job is fulfilling (P6-T5's SLA slot). */
  sla?: SlaBadge | null;
}

export interface WorkOrderDetailResponse {
  workOrder: WorkOrderDetail;
  request: WorkOrderRequestContext;
}

export interface WorkOrderListResponse {
  data: WorkOrderSummary[];
  nextCursor: string | null;
}

export interface WorkOrderListQuery {
  cursor?: string;
  limit?: number;
  status?: WorkOrderStatus;
}

function asQuery(query: WorkOrderListQuery): Record<string, QueryValue> {
  return {
    cursor: query.cursor,
    limit: query.limit,
    status: query.status,
  };
}

export const workOrdersApi = {
  /** The whole board for a dispatcher; `status` narrows it. */
  list: (organizationId: string, query: WorkOrderListQuery = {}) =>
    api.get<WorkOrderListResponse>(`/organizations/${organizationId}/work-orders`, {
      query: asQuery(query),
    }),

  /** The caller's own queue. The server decides what "mine" means. */
  mine: (organizationId: string, query: WorkOrderListQuery = {}) =>
    api.get<WorkOrderListResponse>(`/organizations/${organizationId}/me/work-orders`, {
      query: asQuery(query),
    }),

  detail: (organizationId: string, workOrderId: string) =>
    api.get<WorkOrderDetailResponse>(`/organizations/${organizationId}/work-orders/${workOrderId}`),

  setStatus: (
    organizationId: string,
    workOrderId: string,
    input: { status: WorkOrderStatusAction; note?: string },
  ) =>
    api.post<WorkOrderDetailResponse>(
      `/organizations/${organizationId}/work-orders/${workOrderId}/status`,
      { body: input },
    ),

  addTask: (organizationId: string, workOrderId: string, label: string) =>
    api.post<WorkOrderDetailResponse>(
      `/organizations/${organizationId}/work-orders/${workOrderId}/tasks`,
      { body: { label } },
    ),

  updateTask: (
    organizationId: string,
    workOrderId: string,
    taskId: string,
    input: { label?: string; done?: boolean },
  ) =>
    api.patch<WorkOrderDetailResponse>(
      `/organizations/${organizationId}/work-orders/${workOrderId}/tasks/${taskId}`,
      { body: input },
    ),

  addLog: (
    organizationId: string,
    workOrderId: string,
    input: { minutes: number; note?: string },
  ) =>
    api.post<WorkOrderDetailResponse>(
      `/organizations/${organizationId}/work-orders/${workOrderId}/logs`,
      { body: input },
    ),
};
