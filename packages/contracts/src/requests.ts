import { CANCEL_REASONS, REQUEST_PRIORITIES, REQUEST_STATUSES } from '@fixflow/shared';
import { z } from 'zod';

/**
 * Maintenance requests over HTTP (P5-T3).
 *
 * The status and priority vocabularies come from `@fixflow/shared`, which is also
 * what the database CHECK constraints and the status machine use — so a value the
 * API accepts is a value the workflow and the schema both know.
 *
 * `description` is **not** in the list schema. A list of 25 requests does not need
 * 25 bodies of text, and shipping them makes the list payload large enough that
 * the table feels slow for a reason nobody can see. It is in the detail schema,
 * where somebody is reading one request.
 */
export const requestStatusSchema = z.enum(REQUEST_STATUSES);
export const requestPrioritySchema = z.enum(REQUEST_PRIORITIES);
export const requestSourceSchema = z.enum(['web', 'staff']);

/**
 * The SLA badge, as a request carries it (P7-T5).
 *
 * Declared here rather than imported from `sla.ts` to keep the two contract modules
 * acyclic: `sla.ts` describes policies and the queue, this one describes a request,
 * and the badge is part of a request's shape.
 */
export const requestSlaBadgeSchema = z.object({
  state: z.enum(['met', 'completed', 'breached', 'at_risk', 'on_track']),
  policyVersion: z.number().int(),
  responseDueAt: z.string().datetime(),
  responseMetAt: z.string().datetime().nullable(),
  resolutionDueAt: z.string().datetime(),
  completedAt: z.string().datetime().nullable(),
  pausedAt: z.string().datetime().nullable(),
  pausedTotalSeconds: z.number().int(),
  breachedAt: z.string().datetime().nullable(),
  escalationLevel: z.number().int(),
  responseMissed: z.boolean(),
});

export const requestSummarySchema = z.object({
  id: z.string().uuid(),
  /** Human-facing, sequential per tenant, never reused: `REQ-000123`. */
  code: z.string(),
  title: z.string(),
  status: requestStatusSchema,
  priority: requestPrioritySchema,
  source: requestSourceSchema,
  isEmergency: z.boolean(),
  propertyId: z.string().uuid(),
  unitId: z.string().uuid().nullable(),
  categoryId: z.string().uuid().nullable(),
  assetId: z.string().uuid().nullable(),
  requesterMemberId: z.string().uuid(),
  /** Joined from the requester's account, so a list is readable without N+1. */
  requesterName: z.string(),
  /** Bumped on every write; a client that sends a stale value gets `409`. */
  version: z.number().int(),
  reopenCount: z.number().int(),
  closedAt: z.string().datetime().nullable(),
  cancelledReason: z.string().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  /**
   * The service level, or `null` when the tenant has no policy (P7-T5).
   *
   * **Optional, and the three states mean three different things:** present with a
   * badge is a promise being tracked; present and `null` is a tenant that has not
   * configured one; absent is a response that did not resolve a badge at all (the
   * related list on a detail page). Collapsing the last two into `null` is how a UI
   * ends up claiming "no service level" about a request nobody looked up.
   *
   * On the *summary* because the plan asks for a breach indicator in the list, and a
   * list that fetched a badge per row would turn one screen into 26 requests.
   */
  sla: requestSlaBadgeSchema.nullable().optional(),
});

export const requestDetailResponseSchema = z.object({
  request: requestSummarySchema.extend({ description: z.string() }),
  /** Requests explicitly linked as "the same problem" (edgeCases Q38). */
  related: z.array(requestSummarySchema),
});

export const requestListResponseSchema = z.object({
  data: z.array(requestSummarySchema),
  nextCursor: z.string().nullable(),
});

/**
 * Filters a queue actually uses.
 *
 * `mine=true` is separate from `requesterId` on purpose: "my requests" is a
 * permission-shaped question (every resident asks it), while filtering by a
 * specific member is a management view. A resident who sends `requesterId` for
 * somebody else still sees only their own rows — the scope wins.
 */
export const requestListQuerySchema = z
  .object({
    cursor: z.string().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(25),
    status: requestStatusSchema.optional(),
    priority: requestPrioritySchema.optional(),
    categoryId: z.string().uuid().optional(),
    unitId: z.string().uuid().optional(),
    propertyId: z.string().uuid().optional(),
    requesterId: z.string().uuid().optional(),
    mine: z
      .enum(['true', 'false'])
      .optional()
      .transform((value) => value === 'true'),
    /**
     * Arabic-aware, case-insensitive match on code, title, description, or the
     * unit label. Blank means "no filter" — the search box clears by sending `q=`.
     */
    q: z.string().trim().max(80).optional(),
    /** Inclusive lower bound on `created_at` (ISO-8601). */
    from: z.string().datetime().optional(),
    to: z.string().datetime().optional(),
  })
  .strict();

export const createRequestRequestSchema = z
  .object({
    propertyId: z.string().uuid(),
    unitId: z.string().uuid().optional(),
    categoryId: z.string().uuid().optional(),
    assetId: z.string().uuid().optional(),
    title: z.string().trim().min(1).max(140),
    description: z.string().trim().min(1).max(4000),
    /**
     * The short emergency flow (edgeCases Q40): location, description, and a
     * priority the manager can adjust — the category may be set later by staff.
     */
    isEmergency: z.boolean().optional(),
    /**
     * File on somebody else's behalf (edgeCases Q33).
     *
     * The case is a manager opening a request on a unit **nobody lives in** — a
     * vacant flat a site visit found a leak in. Without this the manager becomes
     * the requester of their own complaint, which then appears in their "my
     * requests" and credits them for reporting it.
     *
     * Requiring `request.create_on_behalf` is enforced in the service, not here:
     * the schema is shared with the browser, which must not be the thing deciding
     * an authorisation question. A caller without the permission sending this
     * field is refused rather than silently ignored — an ignored field is how a
     * UI ships a control that appears to work.
     */
    requesterMemberId: z.string().uuid().optional(),
  })
  .strict();

export const updateRequestRequestSchema = z
  .object({
    title: z.string().trim().min(1).max(140).optional(),
    description: z.string().trim().min(1).max(4000).optional(),
    priority: requestPrioritySchema.optional(),
    categoryId: z.string().uuid().nullable().optional(),
    /** Optimistic locking: the version the client last read (edgeCases E49). */
    version: z.number().int().min(1).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'at least one field must be provided',
  });

export const cancelRequestRequestSchema = z
  .object({
    reason: z.enum(CANCEL_REASONS),
    /** Free text for `other`, and context for every other reason. */
    note: z.string().trim().max(500).optional(),
  })
  .strict();

export const reopenRequestRequestSchema = z
  .object({
    reason: z.string().trim().min(1).max(500),
  })
  .strict();

export const relatedRequestRequestSchema = z
  .object({
    relatedRequestId: z.string().uuid(),
  })
  .strict();

/**
 * The statuses a client may ask for by name (P6-T6).
 *
 * Two omissions, each for its own reason:
 *
 *  - **`cancelled`** has a fixed vocabulary of reasons and its own route
 *    (`POST /:id/cancel`); accepting it here would let a caller bypass the list
 *    that makes cancellations countable (Q24).
 *  - **leaving `closed`** is `reopen`, which owns the seven-day window. Allowing it
 *    through this route would be a second door to the same decision, and the
 *    window would be the thing that gets skipped.
 */
export const requestStatusTargetSchema = z.enum([
  'pending',
  'assigned',
  'in_progress',
  'waiting_parts',
  'resolved',
  'closed',
  'rejected',
]);

/**
 * One move along the status table.
 *
 * The machine still decides whether the move exists for this actor, and whether it
 * needs a reason (`REOPEN`-style edges do). `version` is required because this is a
 * write from a board that may have been rendered minutes ago: the second dispatcher
 * to drag a card loses with `409 STALE_VERSION` instead of overwriting the first.
 */
export const updateRequestStatusRequestSchema = z
  .object({
    status: requestStatusTargetSchema,
    reason: z.string().trim().min(1).max(500).optional(),
    version: z.number().int().min(1),
  })
  .strict();

export type RequestSummary = z.infer<typeof requestSummarySchema>;
export type RequestSlaBadge = z.infer<typeof requestSlaBadgeSchema>;
export type RequestDetailResponse = z.infer<typeof requestDetailResponseSchema>;
export type RequestListQuery = z.infer<typeof requestListQuerySchema>;
export type RequestListResponse = z.infer<typeof requestListResponseSchema>;
export type CreateRequestRequest = z.infer<typeof createRequestRequestSchema>;
export type UpdateRequestRequest = z.infer<typeof updateRequestRequestSchema>;
export type CancelRequestRequest = z.infer<typeof cancelRequestRequestSchema>;
export type ReopenRequestRequest = z.infer<typeof reopenRequestRequestSchema>;
export type RequestStatusTarget = z.infer<typeof requestStatusTargetSchema>;
export type UpdateRequestStatusRequest = z.infer<typeof updateRequestStatusRequestSchema>;
export type RelatedRequestRequest = z.infer<typeof relatedRequestRequestSchema>;

/**
 * Comments and the timeline (P5-T5).
 *
 * A comment's `visibility` is stored, not inferred from the author's role: the same
 * manager writes both kinds, and a rule like "managers' comments are internal" would
 * make every manager's reply invisible to the person who filed the request
 * (edgeCases Q24).
 */
export const commentVisibilitySchema = z.enum(['public', 'internal']);

export const requestCommentSchema = z.object({
  id: z.string().uuid(),
  requestId: z.string().uuid(),
  authorMemberId: z.string().uuid(),
  authorName: z.string(),
  body: z.string(),
  visibility: commentVisibilitySchema,
  createdAt: z.string().datetime(),
});

export const requestCommentListResponseSchema = z.object({
  data: z.array(requestCommentSchema),
  nextCursor: z.string().nullable(),
});

export const addCommentRequestSchema = z
  .object({
    body: z.string().trim().min(1).max(4000),
    /**
     * Omitted means `public`: a comment is visible unless somebody deliberately
     * hides it, which is the safer default for a resident reading their own thread.
     */
    visibility: commentVisibilitySchema.optional(),
  })
  .strict();

/**
 * One timeline entry.
 *
 * The payload is deliberately opaque-ish: `data` holds whatever the event type
 * needs (before/after values, a reason, a related id) and the interface renders it
 * per type. What is **not** here is internal note content — an internal comment's
 * event carries its id and visibility, never its text.
 */
export const activityEventSchema = z.object({
  id: z.string().uuid(),
  requestId: z.string().uuid(),
  type: z.string(),
  actorMemberId: z.string().uuid().nullable(),
  actorName: z.string().nullable(),
  data: z.record(z.unknown()),
  createdAt: z.string().datetime(),
});

export const activityEventListResponseSchema = z.object({
  data: z.array(activityEventSchema),
  nextCursor: z.string().nullable(),
});

export const feedQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(25),
    cursor: z.string().max(200).optional(),
  })
  .strict();

export type CommentVisibility = z.infer<typeof commentVisibilitySchema>;
export type RequestComment = z.infer<typeof requestCommentSchema>;
export type RequestCommentListResponse = z.infer<typeof requestCommentListResponseSchema>;
export type AddCommentRequest = z.infer<typeof addCommentRequestSchema>;
export type ActivityEvent = z.infer<typeof activityEventSchema>;
export type ActivityEventListResponse = z.infer<typeof activityEventListResponseSchema>;
export type FeedQuery = z.infer<typeof feedQuerySchema>;
