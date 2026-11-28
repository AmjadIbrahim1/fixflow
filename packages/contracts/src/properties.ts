import { z } from 'zod';

/**
 * Properties, buildings, units, and the people linked to a unit (P4-T2).
 *
 * Three conventions run through this file:
 *
 *  - Every request schema is `.strict()`, so a client that sends `tenantId`
 *    (or a typo) is rejected with `400` instead of having the field silently
 *    ignored. Tenancy is never accepted from the client (Global Constraint 4).
 *  - Every response carries `deletedAt` rather than hiding deleted rows from the
 *    type. A manager who asked for `includeDeleted` needs to render the state,
 *    and a row that vanished from the schema would make "restore" impossible to
 *    describe.
 *  - The list envelope is `{ data, nextCursor }` — cursor pagination (Q62), not
 *    offset. Offset pages shift under inserts, which for a property list sorted
 *    by creation time means an operator can miss a row while paging.
 */

/**
 * A soft-deleted row keeps its id, so "deleted" is a field, not an absence.
 * `null` means live; a timestamp means it was retired at that moment.
 */
const deletedAtSchema = z.string().datetime().nullable();

export const propertySummarySchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  /** Operator code, unique per tenant among live properties. */
  code: z.string(),
  address: z.string().nullable(),
  city: z.string().nullable(),
  deletedAt: deletedAtSchema,
  createdAt: z.string().datetime(),
});

/**
 * One page of properties.
 *
 * `nextCursor` is opaque on purpose: it encodes the sort key of the last row, so
 * a client that stores it cannot accidentally construct a "cursor" pointing at a
 * row it is not supposed to see.
 */
export const propertyListResponseSchema = z.object({
  data: z.array(propertySummarySchema),
  nextCursor: z.string().nullable(),
});

export const propertyListQuerySchema = z
  .object({
    cursor: z.string().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(25),
    /** Case-insensitive match on name, code, or city. */
    q: z.string().trim().min(1).max(80).optional(),
    city: z.string().trim().min(1).max(80).optional(),
    /**
     * Managers only: deleted rows are a management view. A caller without
     * `property.manage` who asks for them gets `403`, not a silently filtered
     * list — a filter that looks like it worked is worse than a refusal.
     */
    includeDeleted: z
      .enum(['true', 'false'])
      .optional()
      .transform((value) => value === 'true'),
  })
  .strict();

export const createPropertyRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    /** Same shape the database CHECK enforces: no spaces, no leading symbol. */
    code: z
      .string()
      .trim()
      .min(1)
      .max(32)
      .regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, {
        message:
          'code must be letters, digits, hyphen or underscore, and start with a letter or digit',
      }),
    address: z.string().trim().min(1).max(300).optional(),
    city: z.string().trim().min(1).max(80).optional(),
  })
  .strict();

export const updatePropertyRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    code: z
      .string()
      .trim()
      .min(1)
      .max(32)
      .regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/)
      .optional(),
    address: z.string().trim().max(300).nullable().optional(),
    city: z.string().trim().max(80).nullable().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'at least one field must be provided',
  });

export const buildingSummarySchema = z.object({
  id: z.string().uuid(),
  propertyId: z.string().uuid(),
  name: z.string(),
  floors: z.number().int().nullable(),
  unitCount: z.number().int(),
  deletedAt: deletedAtSchema,
  createdAt: z.string().datetime(),
});

export const createBuildingRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    floors: z.number().int().min(0).max(300).optional(),
  })
  .strict();

export const updateBuildingRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    floors: z.number().int().min(0).max(300).nullable().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'at least one field must be provided',
  });

export const unitStatusSchema = z.enum(['vacant', 'occupied']);

export const unitSummarySchema = z.object({
  id: z.string().uuid(),
  buildingId: z.string().uuid(),
  label: z.string(),
  floor: z.number().int(),
  bedrooms: z.number().int().nullable(),
  status: unitStatusSchema,
  deletedAt: deletedAtSchema,
  createdAt: z.string().datetime(),
});

export const propertyDetailResponseSchema = z.object({
  property: propertySummarySchema,
  buildings: z.array(buildingSummarySchema),
});

export const buildingUnitsResponseSchema = z.object({
  data: z.array(unitSummarySchema),
});

export const createUnitRequestSchema = z
  .object({
    label: z.string().trim().min(1).max(40),
    floor: z.number().int().min(-10).max(200).optional(),
    bedrooms: z.number().int().min(0).max(20).optional(),
  })
  .strict();

/**
 * `buildingId` is here so a unit can be moved between buildings (edgeCases E32).
 * The unit keeps its id, so every historical reference to it stays valid; only
 * the building changes.
 */
export const updateUnitRequestSchema = z
  .object({
    label: z.string().trim().min(1).max(40).optional(),
    floor: z.number().int().min(-10).max(200).optional(),
    bedrooms: z.number().int().min(0).max(20).nullable().optional(),
    status: unitStatusSchema.optional(),
    buildingId: z.string().uuid().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'at least one field must be provided',
  });

export const unitMemberRelationSchema = z.enum(['owner', 'tenant', 'occupant']);

export const unitMemberSummarySchema = z.object({
  id: z.string().uuid(),
  memberId: z.string().uuid(),
  /** The person's display name, joined from the membership's user. */
  name: z.string(),
  relation: unitMemberRelationSchema,
  isPrimary: z.boolean(),
});

export const addUnitMemberRequestSchema = z
  .object({
    memberId: z.string().uuid(),
    relation: unitMemberRelationSchema.optional(),
    /**
     * Makes this person the unit's main contact. The database allows one primary
     * per unit, so promoting someone demotes whoever held it.
     */
    isPrimary: z.boolean().optional(),
  })
  .strict();

export const unitAssetSummarySchema = z.object({
  id: z.string().uuid(),
  category: z.string(),
  name: z.string(),
  serial: z.string().nullable(),
  status: z.enum(['active', 'retired']),
});

export const unitDetailResponseSchema = z.object({
  unit: unitSummarySchema,
  property: propertySummarySchema,
  building: buildingSummarySchema,
  members: z.array(unitMemberSummarySchema),
  assets: z.array(unitAssetSummarySchema),
});

/** A restored row is returned whole, so the client can update its cache. */
export const restorePropertyResponseSchema = z.object({
  property: propertySummarySchema,
});

export type PropertySummary = z.infer<typeof propertySummarySchema>;
export type PropertyListQuery = z.infer<typeof propertyListQuerySchema>;
export type PropertyListResponse = z.infer<typeof propertyListResponseSchema>;
export type CreatePropertyRequest = z.infer<typeof createPropertyRequestSchema>;
export type UpdatePropertyRequest = z.infer<typeof updatePropertyRequestSchema>;
export type BuildingSummary = z.infer<typeof buildingSummarySchema>;
export type CreateBuildingRequest = z.infer<typeof createBuildingRequestSchema>;
export type UpdateBuildingRequest = z.infer<typeof updateBuildingRequestSchema>;
export type UnitStatus = z.infer<typeof unitStatusSchema>;
export type UnitSummary = z.infer<typeof unitSummarySchema>;
export type PropertyDetailResponse = z.infer<typeof propertyDetailResponseSchema>;
export type BuildingUnitsResponse = z.infer<typeof buildingUnitsResponseSchema>;
export type CreateUnitRequest = z.infer<typeof createUnitRequestSchema>;
export type UpdateUnitRequest = z.infer<typeof updateUnitRequestSchema>;
export type UnitMemberRelation = z.infer<typeof unitMemberRelationSchema>;
export type UnitMemberSummary = z.infer<typeof unitMemberSummarySchema>;
export type AddUnitMemberRequest = z.infer<typeof addUnitMemberRequestSchema>;
export type UnitDetailResponse = z.infer<typeof unitDetailResponseSchema>;
export type RestorePropertyResponse = z.infer<typeof restorePropertyResponseSchema>;
