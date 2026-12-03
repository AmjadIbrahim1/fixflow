import { LOCALES, MAX_OPEN_WORK_ORDERS_LIMIT, isTimeZone } from '@fixflow/shared';
import { z } from 'zod';

import { organizationSummarySchema } from './organizations.js';

/**
 * Organization settings over HTTP (P10-T3).
 *
 * Two shapes, one reason: the tenant *identity* (name, slug, timezone) lives in
 * real columns, and the *preferences* live in `organizations.settings` jsonb.
 * The API returns both flattened, because the screen edits them in one form and
 * an operator should not have to know which column a field came from.
 *
 * The request is a strict patch with every field optional — a screen that saves
 * one field must not have to send the nine it did not touch — and the response
 * is the full row, so a save is also a refresh and the client never has to
 * guess how the server normalised a value.
 */

export const slugSchema = z
  .string()
  .trim()
  .min(2)
  .max(48)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, {
    message: 'slug must be lowercase letters, digits and single hyphens',
  });

/**
 * A time zone the runtime can format in.
 *
 * Validated here rather than in the service so a bad name is a `400` naming the
 * field: the timezone decides every SLA deadline, and a stored typo would only
 * surface when a clock was computed — quietly, and in the wrong direction.
 */
export const timeZoneSchema = z
  .string()
  .min(1)
  .max(64)
  .refine(isTimeZone, { message: 'timezone must be a valid IANA zone' });

/**
 * The editable settings, as one object.
 *
 * The stored column is jsonb and read leniently (`readOrganizationSettings`);
 * this schema is the strict boundary, so the database never receives a value the
 * reader would have to discard.
 */
export const organizationSettingsSchema = z.object({
  defaultLocale: z.enum(LOCALES),
  joinApprovalRequired: z.boolean(),
  autoAssignWorkOrders: z.boolean(),
  maxOpenWorkOrdersPerTechnician: z.number().int().min(1).max(MAX_OPEN_WORK_ORDERS_LIMIT),
});

export const organizationSettingsResponseSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  slug: z.string(),
  timezone: z.string(),
  defaultLocale: z.enum(LOCALES),
  joinApprovalRequired: z.boolean(),
  autoAssignWorkOrders: z.boolean(),
  maxOpenWorkOrdersPerTechnician: z.number().int(),
});

/**
 * A patch. Every field optional, `strict()` so an unknown key is refused rather
 * than ignored — the router-wide guard that rejects `tenant_id` in a body depends
 * on this being strict rather than silently dropping what it does not know.
 */
export const updateOrganizationSettingsRequestSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    slug: slugSchema.optional(),
    timezone: timeZoneSchema.optional(),
    defaultLocale: z.enum(LOCALES).optional(),
    joinApprovalRequired: z.boolean().optional(),
    autoAssignWorkOrders: z.boolean().optional(),
    maxOpenWorkOrdersPerTechnician: z
      .number()
      .int()
      .min(1)
      .max(MAX_OPEN_WORK_ORDERS_LIMIT)
      .optional(),
  })
  .strict();

export const deleteOrganizationResponseSchema = z.object({
  /** When access ended. */
  deletedAt: z.string().datetime(),
  /** When the purge job removes the tenant's rows and objects (edgeCases Q17). */
  purgeAfter: z.string().datetime(),
});

/**
 * What `GET /organizations/resolve/:slug` answers (edgeCases Q16).
 *
 * The organization summary is the whole payload: a slug that used to belong to a
 * tenant resolves to its **current** handle, which is the redirect. Nothing is
 * added about why it changed or when — that is the tenant's history, not a
 * stranger's information.
 */
export const resolveOrganizationSlugResponseSchema = z.object({
  organization: organizationSummarySchema,
  /** True when the requested slug was a former handle rather than the current one. */
  redirected: z.boolean(),
});

export type OrganizationSettings = z.infer<typeof organizationSettingsSchema>;
export type OrganizationSettingsResponse = z.infer<typeof organizationSettingsResponseSchema>;
export type UpdateOrganizationSettingsRequest = z.infer<
  typeof updateOrganizationSettingsRequestSchema
>;
export type DeleteOrganizationResponse = z.infer<typeof deleteOrganizationResponseSchema>;
export type ResolveOrganizationSlugResponse = z.infer<typeof resolveOrganizationSlugResponseSchema>;
