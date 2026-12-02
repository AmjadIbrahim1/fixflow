import { PERMISSIONS } from '@fixflow/shared';
import { z } from 'zod';

/**
 * Role management over HTTP (P10-T1).
 *
 * The screen this contract serves is a matrix, so the shapes are chosen for that
 * screen rather than for the database:
 *
 *  - A role carries its **grants** inline. A page of six roles and a separate
 *    grants endpoint is a page that renders a matrix in two round trips and can
 *    disagree with itself between them.
 *  - The list also returns the **catalogue** — every permission that exists. The
 *    matrix has to show the capabilities nobody holds yet, and a client that
 *    derived that list from the roles would be unable to offer a first grant.
 *  - `memberCount` is on the role because "disable this role" is a decision about
 *    people: an operator needs to know how many before they pull the brake.
 */

export const permissionEffectSchema = z.enum(['allow', 'deny']);

/**
 * A capability, spelled as the code spells it.
 *
 * `z.enum(PERMISSIONS)` rather than `z.string()`: the catalogue is a compile-time
 * constant, so a typo is a 400 from the contract instead of a row whose foreign
 * key fails at insert time — and the union keeps the web app honest as well.
 */
export const permissionKeySchema = z.enum(PERMISSIONS);

export const permissionGrantSchema = z.object({
  permission: permissionKeySchema,
  effect: permissionEffectSchema,
});

/**
 * The grants a write carries.
 *
 * One row per permission: `(role_id, permission_key)` is the primary key, so a
 * repeated key is a database error rather than a decision — and a role that says
 * both "allow" and "deny" the same thing is a contradiction the UI could never
 * render meaningfully.
 */
const grantsSchema = z
  .array(permissionGrantSchema)
  .max(PERMISSIONS.length)
  .refine((grants) => new Set(grants.map((grant) => grant.permission)).size === grants.length, {
    message: 'each permission may appear at most once',
  });

/** A role as the list and the editor read it. */
export const roleSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  description: z.string().nullable(),
  /** One of the six shipped roles: read-only, duplicable, never renamed (Q22). */
  isSystem: z.boolean(),
  /** `org_admin`, `technician`, … for a system role; null for a tenant's own. */
  systemKey: z.string().nullable(),
  /** Disabled roles grant nothing at all, and stay listed for the history (Q18). */
  isDisabled: z.boolean(),
  /** How many members hold it, which is what a disable warns about. */
  memberCount: z.number().int(),
  grants: z.array(permissionGrantSchema),
  updatedAt: z.string().datetime(),
});

export const roleListResponseSchema = z.object({
  data: z.array(roleSchema),
  /** Every permission the product implements, in catalogue order. */
  catalog: z.array(permissionKeySchema),
});

export const roleDetailResponseSchema = z.object({ role: roleSchema });

/** A new role. `isSystem` is not here: tenants cannot mint system roles. */
export const createRoleRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(60),
    description: z.string().trim().max(200).nullable().optional(),
    grants: grantsSchema,
  })
  .strict();

/**
 * A copy of an existing role, including a system one — which is the supported way
 * to "change" a system role without editing it (Q22).
 */
export const duplicateRoleRequestSchema = z
  .object({
    /** Omitted means "<source name> (copy)". */
    name: z.string().trim().min(1).max(60).optional(),
  })
  .strict();

/**
 * An edit to a tenant role.
 *
 * `grants` **replaces** the matrix rather than merging into it: the UI saves what
 * is on screen, and a merge would make removing a permission impossible without a
 * second endpoint to express "remove".
 */
export const updateRoleRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(60).optional(),
    description: z.string().trim().max(200).nullable().optional(),
    grants: grantsSchema.optional(),
    isDisabled: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'a role update must change at least one field',
  });

export type PermissionEffectValue = z.infer<typeof permissionEffectSchema>;
export type PermissionKeyValue = z.infer<typeof permissionKeySchema>;
export type PermissionGrantValue = z.infer<typeof permissionGrantSchema>;
export type RoleDetail = z.infer<typeof roleSchema>;
export type RoleListResponse = z.infer<typeof roleListResponseSchema>;
export type RoleDetailResponse = z.infer<typeof roleDetailResponseSchema>;
export type CreateRoleRequest = z.infer<typeof createRoleRequestSchema>;
export type DuplicateRoleRequest = z.infer<typeof duplicateRoleRequestSchema>;
export type UpdateRoleRequest = z.infer<typeof updateRoleRequestSchema>;
