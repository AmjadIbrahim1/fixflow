import { REQUEST_PRIORITIES, REQUEST_STATUSES, WORK_ORDER_STATUSES } from '@fixflow/shared';
import { z } from 'zod';

import { requestSlaBadgeSchema } from './requests.js';

/**
 * Work orders over HTTP (P6-T3).
 *
 * A work order is a *job* carved out of a request (Q21): "replace the valve" and
 * "repaint the ceiling" are one report and two jobs, each assigned and completed
 * on its own. That is why the request's status is derived (P6-T2) and why these
 * schemas never let a client write the parent's status — it is a consequence, not
 * an input.
 *
 * `version` follows the same optimistic-locking pattern as requests: a client sends
 * the version it last read, and a stale value is refused with the current version
 * rather than silently overwriting a colleague's reschedule.
 */

export const workOrderStatusSchema = z.enum(WORK_ORDER_STATUSES);
export const workOrderAssignmentRoleSchema = z.enum(['lead', 'helper']);

/**
 * The statuses a person may move an order to.
 *
 * `assigned` is the starting state and is not reachable again through this route:
 * unassigning is its own operation, so "back to assigned" cannot be used to erase
 * who had the job.
 */
export const workOrderStatusActionSchema = z.enum([
  'in_progress',
  'waiting_parts',
  'completed',
  'cancelled',
]);

export const workOrderAssignmentSchema = z.object({
  id: z.string().uuid(),
  memberId: z.string().uuid(),
  memberName: z.string(),
  role: workOrderAssignmentRoleSchema,
  assignedAt: z.string().datetime(),
  respondedAt: z.string().datetime().nullable(),
  unassignedAt: z.string().datetime().nullable(),
});

export const workOrderTaskSchema = z.object({
  id: z.string().uuid(),
  position: z.number().int(),
  label: z.string(),
  done: z.boolean(),
  doneByMemberId: z.string().uuid().nullable(),
  doneAt: z.string().datetime().nullable(),
});

export const workLogSchema = z.object({
  id: z.string().uuid(),
  authorMemberId: z.string().uuid(),
  authorName: z.string(),
  minutes: z.number().int(),
  note: z.string().nullable(),
  createdAt: z.string().datetime(),
});

export const workOrderSummarySchema = z.object({
  id: z.string().uuid(),
  requestId: z.string().uuid(),
  /** Joined from the request so a work list is readable without N+1. */
  requestCode: z.string(),
  requestTitle: z.string(),
  requestPriority: z.enum(REQUEST_PRIORITIES),
  title: z.string(),
  status: workOrderStatusSchema,
  scheduledAt: z.string().datetime().nullable(),
  startedAt: z.string().datetime().nullable(),
  completedAt: z.string().datetime().nullable(),
  version: z.number().int(),
  assignmentCount: z.number().int(),
  taskCount: z.number().int(),
  tasksDone: z.number().int(),
  /**
   * The *request's* service level, not the work order's scheduled date.
   *
   * A technician looking at their list needs to know which job is about to blow a
   * promise, and that promise belongs to the request — a work order's own
   * `scheduled_at` is the plan, not the deadline (P7-T5 asks for the badge in
   * "request/work-order lists").
   *
   * Three states, the same as the request list: present = tracked, `null` = this
   * tenant has no policy covering it, absent = the caller did not ask for badges
   * (the detail's related work orders) rather than "there is none".
   */
  sla: requestSlaBadgeSchema.nullable().optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export const workOrderDetailSchema = workOrderSummarySchema.extend({
  assignments: z.array(workOrderAssignmentSchema),
  tasks: z.array(workOrderTaskSchema),
  logs: z.array(workLogSchema),
});

/** The request context a technician needs to do the job without reading the queue. */
export const workOrderRequestContextSchema = z.object({
  id: z.string().uuid(),
  code: z.string(),
  title: z.string(),
  description: z.string(),
  status: z.enum(REQUEST_STATUSES),
  priority: z.enum(REQUEST_PRIORITIES),
  propertyId: z.string().uuid(),
  unitId: z.string().uuid().nullable(),
  requesterName: z.string(),
  /**
   * The promise this job is fulfilling, on the detail screen where the technician
   * spends their time. Same three states as the list: present, `null` (no policy),
   * absent (not resolved).
   */
  sla: requestSlaBadgeSchema.nullable().optional(),
});

export const workOrderDetailResponseSchema = z.object({
  workOrder: workOrderDetailSchema,
  request: workOrderRequestContextSchema,
});

export const workOrderListResponseSchema = z.object({
  data: z.array(workOrderSummarySchema),
  nextCursor: z.string().nullable(),
});

export const workOrderListQuerySchema = z
  .object({
    cursor: z.string().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(25),
    status: workOrderStatusSchema.optional(),
    requestId: z.string().uuid().optional(),
    /** "Assigned to me" — the technician's own queue. */
    mine: z
      .enum(['true', 'false'])
      .optional()
      .transform((value) => value === 'true'),
    /** The dispatcher's queue: live orders with no assignee (edge Q51). */
    unassigned: z
      .enum(['true', 'false'])
      .optional()
      .transform((value) => value === 'true'),
  })
  .strict();

export const createWorkOrderRequestSchema = z
  .object({
    title: z.string().trim().min(1).max(140),
    scheduledAt: z.string().datetime().optional(),
    /** The checklist, in order. Optional: not every job has steps worth listing. */
    tasks: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
  })
  .strict();

export const updateWorkOrderRequestSchema = z
  .object({
    title: z.string().trim().min(1).max(140).optional(),
    scheduledAt: z.string().datetime().nullable().optional(),
    /** Optimistic locking: the version the client last read (edge Q49). */
    version: z.number().int().min(1),
  })
  .strict()
  .refine((value) => value.title !== undefined || value.scheduledAt !== undefined, {
    message: 'at least one field must be provided',
  });

export const assignWorkOrderRequestSchema = z
  .object({
    memberId: z.string().uuid(),
    role: workOrderAssignmentRoleSchema.default('lead'),
    /** A manager may exceed the tenant's open-order cap for this person (edge Q52). */
    overrideCapacity: z.boolean().optional(),
  })
  .strict();

export const unassignWorkOrderRequestSchema = z
  .object({
    memberId: z.string().uuid(),
  })
  .strict();

export const workOrderStatusRequestSchema = z
  .object({
    status: workOrderStatusActionSchema,
    /** Free text for a pause or cancellation, kept in the timeline. */
    note: z.string().trim().max(500).optional(),
  })
  .strict();

export const createWorkOrderTaskRequestSchema = z
  .object({
    label: z.string().trim().min(1).max(200),
    position: z.number().int().min(0).optional(),
  })
  .strict();

export const updateWorkOrderTaskRequestSchema = z
  .object({
    label: z.string().trim().min(1).max(200).optional(),
    done: z.boolean().optional(),
  })
  .strict()
  .refine((value) => value.label !== undefined || value.done !== undefined, {
    message: 'at least one field must be provided',
  });

export const createWorkLogRequestSchema = z
  .object({
    minutes: z.number().int().min(1).max(1_440),
    note: z.string().trim().max(2_000).optional(),
  })
  .strict();

export const workOrderAssignmentResponseSchema = z.object({
  workOrder: workOrderDetailSchema,
  /** Non-blocking notes: `TECHNICIAN_UNAVAILABLE` today, more later. */
  warnings: z.array(z.string()),
});

/**
 * The result of asking the platform to staff an order (P6-T4).
 *
 * `assignedTo: null` is a successful answer: nobody was eligible, the order stays
 * in the unassigned queue, and the dispatcher sees it there. Treating "no
 * candidate" as an error would make an empty pool look like a broken button.
 */
export const autoAssignWorkOrderResponseSchema = z.object({
  workOrder: workOrderDetailSchema,
  assignedTo: z.string().uuid().nullable(),
});

export type WorkOrderAssignment = z.infer<typeof workOrderAssignmentSchema>;
export type WorkOrderTask = z.infer<typeof workOrderTaskSchema>;
export type WorkLog = z.infer<typeof workLogSchema>;
export type WorkOrderSummary = z.infer<typeof workOrderSummarySchema>;
export type WorkOrderDetail = z.infer<typeof workOrderDetailSchema>;
export type WorkOrderDetailResponse = z.infer<typeof workOrderDetailResponseSchema>;
export type WorkOrderListQuery = z.infer<typeof workOrderListQuerySchema>;
export type WorkOrderListResponse = z.infer<typeof workOrderListResponseSchema>;
export type CreateWorkOrderRequest = z.infer<typeof createWorkOrderRequestSchema>;
export type UpdateWorkOrderRequest = z.infer<typeof updateWorkOrderRequestSchema>;
export type AssignWorkOrderRequest = z.infer<typeof assignWorkOrderRequestSchema>;
export type UnassignWorkOrderRequest = z.infer<typeof unassignWorkOrderRequestSchema>;
export type WorkOrderStatusRequest = z.infer<typeof workOrderStatusRequestSchema>;
export type CreateWorkOrderTaskRequest = z.infer<typeof createWorkOrderTaskRequestSchema>;
export type UpdateWorkOrderTaskRequest = z.infer<typeof updateWorkOrderTaskRequestSchema>;
export type CreateWorkLogRequest = z.infer<typeof createWorkLogRequestSchema>;
export type WorkOrderAssignmentResponse = z.infer<typeof workOrderAssignmentResponseSchema>;
export type AutoAssignWorkOrderResponse = z.infer<typeof autoAssignWorkOrderResponseSchema>;
