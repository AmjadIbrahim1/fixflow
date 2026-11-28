import { z } from 'zod';

/**
 * Maintenance categories (P5-T1).
 *
 * The API returns a **tree**, not a flat list: every consumer of categories is a
 * tree view or a cascading picker, and asking each of them to rebuild the
 * parent/child links from `parentId` is asking each of them to get it wrong
 * differently.
 *
 * `isDisabled` is the row's own flag; `effectiveDisabled` is what a picker must
 * obey — true when the category *or any ancestor* is disabled. Both are sent
 * because they answer different questions: "was this turned off?" and "may it be
 * chosen?" (edgeCases E44).
 */
export const categoryPrioritySchema = z.enum(['low', 'medium', 'high', 'critical']);

export interface CategoryNode {
  id: string;
  parentId: string | null;
  nameAr: string;
  nameEn: string;
  /** What a request inherits when this category is chosen (R4). */
  defaultPriority: z.infer<typeof categoryPrioritySchema>;
  sort: number;
  isDisabled: boolean;
  effectiveDisabled: boolean;
  children: CategoryNode[];
}

/**
 * The tree, modelled to exactly three levels.
 *
 * The contract is explicit rather than recursive for two reasons: the product caps
 * depth at three (P5-T1), so a recursive schema would describe a shape the API
 * refuses to create; and an OpenAPI document cannot express a self-referencing
 * Zod schema without hand-written `$ref`s, which drift from the contract the
 * routers actually use.
 *
 * Levels: **root** (this schema) → **branch** (may hold leaves) → **leaf** (always
 * empty `children`).
 */
function categoryNodeShape<TChildren extends z.ZodTypeAny>(children: TChildren) {
  return z.object({
    id: z.string().uuid(),
    parentId: z.string().uuid().nullable(),
    nameAr: z.string(),
    nameEn: z.string(),
    defaultPriority: categoryPrioritySchema,
    sort: z.number().int(),
    isDisabled: z.boolean(),
    effectiveDisabled: z.boolean(),
    children,
  });
}

export const categoryLeafSchema = categoryNodeShape(
  // Always empty: the third level is the floor of the tree.
  z.array(z.object({})).max(0),
);

export const categoryBranchSchema = categoryNodeShape(z.array(categoryLeafSchema));

export const categoryRootSchema = categoryNodeShape(z.array(categoryBranchSchema));

export const categoryListResponseSchema = z.object({
  data: z.array(categoryRootSchema),
});

export const categoryListQuerySchema = z
  .object({
    /**
     * The picker query. Excludes every category that cannot be chosen — its own
     * flag or an ancestor's — with its subtree.
     */
    available: z
      .enum(['true', 'false'])
      .optional()
      .transform((value) => value === 'true'),
    /** The management view: everything live, including disabled branches. */
    includeDisabled: z
      .enum(['true', 'false'])
      .optional()
      .transform((value) => value === 'true'),
  })
  .strict();

export const createCategoryRequestSchema = z
  .object({
    nameAr: z.string().trim().min(1).max(80),
    nameEn: z.string().trim().min(1).max(80),
    parentId: z.string().uuid().optional(),
    defaultPriority: categoryPrioritySchema.optional(),
    sort: z.number().int().min(-10_000).max(10_000).optional(),
  })
  .strict();

export const updateCategoryRequestSchema = z
  .object({
    nameAr: z.string().trim().min(1).max(80).optional(),
    nameEn: z.string().trim().min(1).max(80).optional(),
    /** `null` moves the category to the root; a uuid re-parents it. */
    parentId: z.string().uuid().nullable().optional(),
    defaultPriority: categoryPrioritySchema.optional(),
    sort: z.number().int().min(-10_000).max(10_000).optional(),
    isDisabled: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'at least one field must be provided',
  });

export type CategoryPriority = z.infer<typeof categoryPrioritySchema>;
export type CategoryListQuery = z.infer<typeof categoryListQuerySchema>;
export type CategoryListResponse = z.infer<typeof categoryListResponseSchema>;
export type CreateCategoryRequest = z.infer<typeof createCategoryRequestSchema>;
export type UpdateCategoryRequest = z.infer<typeof updateCategoryRequestSchema>;
