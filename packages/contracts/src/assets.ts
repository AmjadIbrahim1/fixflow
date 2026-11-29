import { z } from 'zod';

/**
 * Assets: the maintained physical things inside a property (P4-T3).
 *
 * An asset belongs to a property and optionally to a unit — a generator serves
 * the building, the air conditioner in flat 12 belongs to that flat. `retired` is
 * a state, not a deletion: a retired asset disappears from the pickers used to
 * open new work, and stays on the history of everything it was ever linked to
 * (edgeCases E37).
 */
const deletedAtSchema = z.string().datetime().nullable();

export const assetStatusSchema = z.enum(['active', 'retired']);

export const assetSummarySchema = z.object({
  id: z.string().uuid(),
  propertyId: z.string().uuid(),
  /** `null` for a property-level asset such as a lift or a generator. */
  unitId: z.string().uuid().nullable(),
  category: z.string(),
  name: z.string(),
  serial: z.string().nullable(),
  installedAt: z.string().datetime().nullable(),
  status: assetStatusSchema,
  deletedAt: deletedAtSchema,
  createdAt: z.string().datetime(),
});

export const assetListQuerySchema = z
  .object({
    cursor: z.string().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(25),
    propertyId: z.string().uuid().optional(),
    unitId: z.string().uuid().optional(),
    /**
     * The picker query is `status=active`: it is what a request form asks for
     * when it offers "which asset is this about?". Retired assets are excluded
     * there and included everywhere else.
     */
    status: assetStatusSchema.optional(),
    /** Case-insensitive match on name, serial, or category. */
    q: z.string().trim().min(1).max(80).optional(),
    includeDeleted: z
      .enum(['true', 'false'])
      .optional()
      .transform((value) => value === 'true'),
  })
  .strict();

export const assetListResponseSchema = z.object({
  data: z.array(assetSummarySchema),
  nextCursor: z.string().nullable(),
});

export const createAssetRequestSchema = z
  .object({
    propertyId: z.string().uuid(),
    unitId: z.string().uuid().optional(),
    category: z.string().trim().min(1).max(60),
    name: z.string().trim().min(1).max(120),
    serial: z.string().trim().min(1).max(80).optional(),
    installedAt: z.string().datetime().optional(),
  })
  .strict();

export const updateAssetRequestSchema = z
  .object({
    category: z.string().trim().min(1).max(60).optional(),
    name: z.string().trim().min(1).max(120).optional(),
    serial: z.string().trim().min(1).max(80).nullable().optional(),
    installedAt: z.string().datetime().nullable().optional(),
    /** Moving an asset to another unit, or to the property itself with `null`. */
    unitId: z.string().uuid().nullable().optional(),
    // No `status`. Retiring is a state change with its own reviewed rule
    // (`POST .../retire` refuses an asset that is already retired), and accepting it
    // here let a PATCH reactivate a retired asset or skip the transition entirely —
    // two doors where only one is guarded.
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'at least one field must be provided',
  });

/**
 * One row of an asset's maintenance history.
 *
 * A deliberately thin row: enough to say "this lift was looked at in March and the
 * job was closed", not enough to be the request itself. Anyone who needs the request
 * follows `requestId`; duplicating its fields here would give two copies of a status
 * that can disagree.
 *
 * `status` stays a free string rather than the request status enum so an old row
 * still parses after the lifecycle gains a status (P6 already added one path); the
 * client renders what the server stored.
 */
export const assetHistoryEntrySchema = z.object({
  requestId: z.string().uuid(),
  title: z.string(),
  status: z.string(),
  createdAt: z.string().datetime(),
});

export const assetDetailResponseSchema = z.object({
  asset: assetSummarySchema,
  history: z.array(assetHistoryEntrySchema),
});

export type AssetStatus = z.infer<typeof assetStatusSchema>;
export type AssetSummary = z.infer<typeof assetSummarySchema>;
export type AssetListQuery = z.infer<typeof assetListQuerySchema>;
export type AssetListResponse = z.infer<typeof assetListResponseSchema>;
export type CreateAssetRequest = z.infer<typeof createAssetRequestSchema>;
export type UpdateAssetRequest = z.infer<typeof updateAssetRequestSchema>;
export type AssetHistoryEntry = z.infer<typeof assetHistoryEntrySchema>;
export type AssetDetailResponse = z.infer<typeof assetDetailResponseSchema>;
