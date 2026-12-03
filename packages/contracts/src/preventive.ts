import {
  MAX_PREVENTIVE_INTERVAL_DAYS,
  MIN_PREVENTIVE_INTERVAL_DAYS,
  PREVENTIVE_MODES,
  REQUEST_STATUSES,
  WORK_ORDER_STATUSES,
} from '@fixflow/shared';
import { z } from 'zod';

/**
 * Preventive schedules over HTTP (P10-T5).
 *
 * The shapes follow the table, with two deliberate exceptions:
 *
 *  - **Names, not just ids.** A schedule screen has to say *which* property and
 *    *which* category without a second request per row, so the projections carry
 *    the resolved names. The ids stay because the edit form posts them back.
 *  - **`nextRunAt` may be `null`.** That is not a missing value: for a
 *    `from_completion` schedule it means "waiting for the generated job to
 *    finish", and rendering it as a date would be inventing one.
 *
 * `startsAt` exists so a schedule can be laid down for next Monday, and so a
 * seeded demo has something due today. It is optional; the default is one interval
 * from now.
 */
export const preventiveModeSchema = z.enum(PREVENTIVE_MODES);

const intervalSchema = z
  .number()
  .int()
  .min(MIN_PREVENTIVE_INTERVAL_DAYS)
  .max(MAX_PREVENTIVE_INTERVAL_DAYS);

export const preventiveScheduleSchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  description: z.string(),
  propertyId: z.string().uuid(),
  propertyName: z.string(),
  unitId: z.string().uuid().nullable(),
  unitLabel: z.string().nullable(),
  assetId: z.string().uuid().nullable(),
  categoryId: z.string().uuid().nullable(),
  /** Both names, like every category projection: the client picks by locale. */
  categoryNameAr: z.string().nullable(),
  categoryNameEn: z.string().nullable(),
  mode: preventiveModeSchema,
  intervalDays: z.number().int(),
  nextRunAt: z.string().datetime().nullable(),
  lastRunAt: z.string().datetime().nullable(),
  isActive: z.boolean(),
  version: z.number().int(),
  createdByMemberId: z.string().uuid(),
  createdByName: z.string().nullable(),
  /** The newest generated cycle, so the row can show what it produced. */
  lastRun: z
    .object({
      requestId: z.string().uuid(),
      requestCode: z.string(),
      requestStatus: z.enum(REQUEST_STATUSES),
      workOrderStatus: z.enum(WORK_ORDER_STATUSES),
      cycleDueAt: z.string().datetime(),
    })
    .nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export const preventiveScheduleListResponseSchema = z.object({
  data: z.array(preventiveScheduleSchema),
});

export const preventiveScheduleResponseSchema = z.object({
  schedule: preventiveScheduleSchema,
});

export const preventiveRunSchema = z.object({
  id: z.string().uuid(),
  cycleDueAt: z.string().datetime(),
  requestId: z.string().uuid(),
  requestCode: z.string(),
  requestStatus: z.enum(REQUEST_STATUSES),
  workOrderId: z.string().uuid(),
  workOrderStatus: z.enum(WORK_ORDER_STATUSES),
  createdAt: z.string().datetime(),
});

export const preventiveScheduleDetailResponseSchema = z.object({
  schedule: preventiveScheduleSchema,
  /** Newest first: the history of a schedule is the point of having one. */
  runs: z.array(preventiveRunSchema),
});

export const createPreventiveScheduleRequestSchema = z
  .object({
    title: z.string().trim().min(1).max(140),
    description: z.string().trim().min(1).max(4_000),
    propertyId: z.string().uuid(),
    unitId: z.string().uuid().optional(),
    assetId: z.string().uuid().optional(),
    categoryId: z.string().uuid().optional(),
    mode: preventiveModeSchema.default('fixed_interval'),
    intervalDays: intervalSchema,
    /** The first slot. Omitted means "one interval from now". */
    startsAt: z.string().datetime().optional(),
  })
  .strict();

export const updatePreventiveScheduleRequestSchema = z
  .object({
    title: z.string().trim().min(1).max(140).optional(),
    description: z.string().trim().min(1).max(4_000).optional(),
    intervalDays: intervalSchema.optional(),
    mode: preventiveModeSchema.optional(),
    /** Pausing stops generation; resuming schedules from now (or the completion). */
    isActive: z.boolean().optional(),
    /** Optimistic locking, like every other edit in the product. */
    version: z.number().int().min(1),
  })
  .strict()
  .refine((value) => Object.keys(value).some((key) => key !== 'version'), {
    message: 'at least one field must be provided',
  });

export type PreventiveSchedule = z.infer<typeof preventiveScheduleSchema>;
export type PreventiveScheduleListResponse = z.infer<typeof preventiveScheduleListResponseSchema>;
export type PreventiveScheduleResponse = z.infer<typeof preventiveScheduleResponseSchema>;
export type PreventiveRun = z.infer<typeof preventiveRunSchema>;
export type PreventiveScheduleDetailResponse = z.infer<
  typeof preventiveScheduleDetailResponseSchema
>;
export type CreatePreventiveScheduleRequest = z.infer<typeof createPreventiveScheduleRequestSchema>;
export type UpdatePreventiveScheduleRequest = z.infer<typeof updatePreventiveScheduleRequestSchema>;
