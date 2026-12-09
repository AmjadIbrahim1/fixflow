import { properties, type Transaction } from '@fixflow/db';
import { AppError } from '@fixflow/shared';
import { and, eq, isNull } from 'drizzle-orm';

import { isUniqueViolation } from './pg-errors.js';

/**
 * Row loading and error translation shared by the tenant-scoped modules.
 *
 * Two things live here because every module needs them and none of them owns
 * them:
 *
 *  1. **A row that belongs to this tenant, or a 404.** The `tenant_id` predicate
 *     is not redundant with row-level security. RLS is the second wall, but a
 *     connection that can bypass it (a superuser, a table owner, a misconfigured
 *     deployment role) would otherwise make every lookup cross-tenant — and this
 *     predicate is also the only wall the API suite can prove, because it runs as
 *     the container's superuser.
 *  2. **"Missing" and "yours-but-not-here" are the same answer.** Distinguishing
 *     them confirms that a row exists to somebody with no business knowing, which
 *     is the enumeration the tenant model exists to prevent.
 */

/** A `404` with a message written for a person reading the interface. */
export function notFound(message = 'العنصر غير موجود.'): AppError {
  return new AppError('NOT_FOUND', 404, message);
}

/**
 * Translates a unique-constraint violation into a `409` that names the field.
 *
 * A caller who sent two identifiers both legitimately theirs cannot act on
 * "conflict"; they can act on "this code is already used". Anything that is not a
 * unique violation is returned untouched, so a genuine bug stays a 500 instead of
 * being disguised as a validation error.
 */
export function conflictOn(error: unknown, field: string, message: string): unknown {
  if (!isUniqueViolation(error)) return error;

  return new AppError('CONFLICT', 409, message, [{ path: field, message: 'already in use' }]);
}

/**
 * Loads a property inside this tenant, or throws `404`.
 *
 * A soft-deleted property is not "a property": treating it as one let a
 * `PATCH /properties/:id` rename a row the list endpoint no longer shows and the
 * delete endpoint refuses to touch again, so the two halves of the API disagreed
 * about whether the row existed. `includeDeleted` is the explicit opt-in for the
 * two callers that legitimately need the tombstone — restore and its conflict
 * check — and every other caller gets the live row or a 404, the same answer a
 * different tenant's id produces.
 */
export async function requirePropertyInTenant(
  tx: Transaction,
  tenantId: string,
  propertyId: string,
  message = 'العقار غير موجود.',
  options: { includeDeleted?: boolean } = {},
) {
  const [row] = await tx
    .select()
    .from(properties)
    .where(
      and(
        eq(properties.tenantId, tenantId),
        eq(properties.id, propertyId),
        options.includeDeleted === true ? undefined : isNull(properties.deletedAt),
      ),
    );

  if (!row) throw notFound(message);
  return row;
}
