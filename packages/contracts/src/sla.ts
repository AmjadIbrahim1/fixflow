import { z } from 'zod';

/**
 * The SLA engine over HTTP (P7-T3/T5).
 *
 * Two audiences share these schemas and they ask different questions:
 *
 *  - A **badge** on a request asks "how much time is left?" — `slaBadgeSchema`.
 *  - A **policy settings page** asks "what are the targets, and which version is
 *    live?" — `slaPolicySchema`.
 *
 * The badge carries its own due dates rather than an id to resolve later: a list of
 * 25 requests must not turn 25 badges into 25 more requests, and a due date is a
 * fact about *this* request, already computed by the engine.
 */

/** Where a clock stands. `at_risk` is a prediction; `breached` is a fact. */
export const slaStateSchema = z.enum(['met', 'completed', 'breached', 'at_risk', 'on_track']);

/**
 * The badge as a request list or detail renders it.
 *
 * `responseMissed` is a boolean rather than a state because "did we answer?" has no
 * remaining-time window to be at risk in — it either happened or it did not.
 */
export const slaBadgeSchema = z.object({
  state: slaStateSchema,
  policyVersion: z.number().int(),
  responseDueAt: z.string().datetime(),
  responseMetAt: z.string().datetime().nullable(),
  resolutionDueAt: z.string().datetime(),
  completedAt: z.string().datetime().nullable(),
  /** Non-null while the clock is stopped, so the UI can say "paused". */
  pausedAt: z.string().datetime().nullable(),
  pausedTotalSeconds: z.number().int(),
  breachedAt: z.string().datetime().nullable(),
  escalationLevel: z.number().int(),
  responseMissed: z.boolean(),
});

export const slaPolicySchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  version: z.number().int(),
  isActive: z.boolean(),
  /** Null for the organization default, set for a category-scoped policy. */
  categoryId: z.string().uuid().nullable(),
  responseMinutes: z.number().int(),
  resolutionMinutes: z.number().int(),
  pauseStatuses: z.array(z.string()),
  criticalMultiplier: z.number(),
  highMultiplier: z.number(),
  /** The version this row replaced; null for the first in a chain. */
  createdFromId: z.string().uuid().nullable(),
  createdAt: z.string().datetime(),
});

export const slaPolicyListResponseSchema = z.object({
  /** The version that applies right now: at most one per scope. */
  data: z.array(slaPolicySchema),
});

export const slaPolicyDetailResponseSchema = z.object({ policy: slaPolicySchema });

/**
 * Creating a policy, or a new version of one.
 *
 * `categoryId` is deliberately not updatable through `PATCH`: moving a policy
 * between scopes would change which requests it governs, and those requests'
 * instances already pinned a version. A policy that should cover a different
 * category is a new policy, which keeps both chains honest.
 */
export const createSlaPolicyRequestSchema = z.object({
  name: z.string().trim().min(1).max(80),
  categoryId: z.string().uuid().nullable().optional(),
  responseMinutes: z
    .number()
    .int()
    .min(1)
    .max(60 * 24 * 30),
  resolutionMinutes: z
    .number()
    .int()
    .min(1)
    .max(60 * 24 * 90),
  pauseStatuses: z
    .array(z.enum(['waiting_parts']))
    .max(1)
    .optional(),
  criticalMultiplier: z.number().gt(0).lte(1).optional(),
  highMultiplier: z.number().gt(0).lte(1).optional(),
});

/**
 * Editing a policy creates a new version of the same chain.
 *
 * The name is not editable here for the same reason the scope is not: the chain is
 * identified by name, so a rename is a new chain, and every running instance's
 * `policy_version` should continue to refer to a row in a chain that kept its name.
 */
export const updateSlaPolicyRequestSchema = z
  .object({
    responseMinutes: z
      .number()
      .int()
      .min(1)
      .max(60 * 24 * 30)
      .optional(),
    resolutionMinutes: z
      .number()
      .int()
      .min(1)
      .max(60 * 24 * 90)
      .optional(),
    pauseStatuses: z
      .array(z.enum(['waiting_parts']))
      .max(1)
      .optional(),
    criticalMultiplier: z.number().gt(0).lte(1).optional(),
    highMultiplier: z.number().gt(0).lte(1).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: 'a policy update must change at least one field',
  });

/** One escalation the scanner recorded, for the request timeline and the queue. */
export const slaEscalationSchema = z.object({
  id: z.string().uuid(),
  instanceId: z.string().uuid(),
  level: z.number().int(),
  reason: z.enum(['response_missed', 'resolution_missed', 'repeat_breach']),
  notifiedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});

export const slaEscalationListResponseSchema = z.object({
  data: z.array(slaEscalationSchema),
});

export type SlaStateValue = z.infer<typeof slaStateSchema>;
export type SlaBadge = z.infer<typeof slaBadgeSchema>;
export type SlaPolicy = z.infer<typeof slaPolicySchema>;
export type SlaPolicyListResponse = z.infer<typeof slaPolicyListResponseSchema>;
export type SlaPolicyDetailResponse = z.infer<typeof slaPolicyDetailResponseSchema>;
export type CreateSlaPolicyRequest = z.infer<typeof createSlaPolicyRequestSchema>;
export type UpdateSlaPolicyRequest = z.infer<typeof updateSlaPolicyRequestSchema>;
export type SlaEscalation = z.infer<typeof slaEscalationSchema>;
export type SlaEscalationListResponse = z.infer<typeof slaEscalationListResponseSchema>;
