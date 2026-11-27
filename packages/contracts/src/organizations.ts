import { z } from 'zod';

/**
 * Organizations: the tenant handle, and the public directory a stranger searches
 * before asking to join one (P3-T8).
 *
 * The summary schema is deliberately three fields. It is the only shape an
 * unauthenticated caller ever receives about a tenant, so it cannot describe
 * members, counts, addresses, or activity — the directory exists to be found,
 * not to be enumerated (edgeCases Q9).
 */

export const organizationSummarySchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  /** Lowercase handle, unique across the platform; used in URLs. */
  slug: z.string(),
});

export const organizationSearchQuerySchema = z
  .object({
    /**
     * Two characters minimum: a one-letter query returns every tenant whose name
     * contains that letter, which is a free enumeration API.
     */
    q: z.string().trim().min(2).max(80),
  })
  .strict();

export const organizationSearchResponseSchema = z.object({
  results: z.array(organizationSummarySchema),
});

export const createOrganizationRequestSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    /**
     * The slug is part of a public URL, so it is constrained on the boundary as
     * well as in the database: lowercase alphanumerics, single hyphens.
     */
    slug: z
      .string()
      .trim()
      .min(2)
      .max(48)
      .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, {
        message: 'slug must be lowercase letters, digits and single hyphens',
      }),
    timezone: z.string().min(1).max(64).optional(),
  })
  .strict();

/**
 * What the creator gets back. `membershipId` and `roleId` are returned because
 * the client needs them immediately: this call is also the moment the caller
 * became an `org_admin`, and the next request will be authorised by that row.
 */
export const createOrganizationResponseSchema = z.object({
  organization: organizationSummarySchema,
  membershipId: z.string().uuid(),
  roleId: z.string().uuid(),
});

export type OrganizationSummary = z.infer<typeof organizationSummarySchema>;
export type OrganizationSearchQuery = z.infer<typeof organizationSearchQuerySchema>;
export type OrganizationSearchResponse = z.infer<typeof organizationSearchResponseSchema>;
export type CreateOrganizationRequest = z.infer<typeof createOrganizationRequestSchema>;
export type CreateOrganizationResponse = z.infer<typeof createOrganizationResponseSchema>;
