import { and, eq, isNotNull, lt, sql } from 'drizzle-orm';

import { organizations } from './schema/organizations.js';
import { requestAttachments } from './schema/requests.js';

import type { Database, Transaction } from './tenant.js';

/**
 * Retention sweeps (P8-T6).
 *
 * Three deletions, each with a different reason, and none of them is "tidy up":
 *
 *  - **A pending upload** is an authorization nobody used. The row was written
 *    before the browser sent the bytes (P5-T4), so a row still `pending` after the
 *    24-hour TTL is either an abandoned form or a probe (edge Q67).
 *  - **A soft-deleted attachment** is metadata kept for a month so an
 *    investigation can still name the file and the person who uploaded it
 *    (edge Q70). After that the row is history nobody is allowed to ask about.
 *  - **An organization past its grace window** is a tenant that asked to leave and
 *    has had thirty days to change its mind (edge Q17). Every tenant table
 *    cascades from `organizations.id`, so this one delete is the whole purge.
 *
 * The predicates are the safety argument, so they are stated as SQL rather than
 * filtered in TypeScript after loading rows: `status = 'pending'` can never match
 * an attached image, and that is asserted by a test rather than trusted.
 *
 * Object storage is deliberately not touched here. The row is the authorization
 * record — with it gone, no presigned URL can be minted for the key — and a
 * driver that lives in the API process is not something the worker should own.
 * Purging the bytes themselves belongs to the storage driver's own lifecycle rule.
 */

/**
 * Deletes abandoned uploads for one tenant and reports how many rows went.
 *
 * `status = 'pending'` is the whole guarantee that an attached photo survives: the
 * check constraint on the table makes `pending` and "has a request" mutually
 * exclusive (P5-T4), so this predicate cannot reach an image that is on a request.
 */
export async function purgePendingAttachments(
  tx: Transaction,
  tenantId: string,
  cutoff: Date,
): Promise<number> {
  const removed = await tx
    .delete(requestAttachments)
    .where(
      and(
        eq(requestAttachments.tenantId, tenantId),
        eq(requestAttachments.status, 'pending'),
        lt(requestAttachments.createdAt, cutoff),
      ),
    )
    .returning({ id: requestAttachments.id });

  return removed.length;
}

/** Deletes attachment metadata that was soft-deleted longer ago than the retention window. */
export async function purgeDeletedAttachments(
  tx: Transaction,
  tenantId: string,
  cutoff: Date,
): Promise<number> {
  const removed = await tx
    .delete(requestAttachments)
    .where(
      and(
        eq(requestAttachments.tenantId, tenantId),
        isNotNull(requestAttachments.deletedAt),
        lt(requestAttachments.deletedAt, cutoff),
      ),
    )
    .returning({ id: requestAttachments.id });

  return removed.length;
}

/** The live tenants a retention sweep must visit. */
export async function listActiveTenantIds(ownerDb: Database): Promise<string[]> {
  const rows = await ownerDb
    .select({ id: organizations.id })
    .from(organizations)
    .where(sql`${organizations.deletedAt} is null`);

  return rows.map((row) => row.id);
}

/**
 * Deletes organizations whose grace window has closed.
 *
 * Runs on the owner connection because it is the one query that has to see every
 * tenant; the connection used here is the same one the SLA scan uses for
 * discovery, and for the same reason. The return value is the ids, which is what
 * an operator wants in the log line — a purge that reports only a number cannot
 * be reconciled against a support ticket.
 */
export async function purgeExpiredOrganizations(ownerDb: Database, now: Date): Promise<string[]> {
  const removed = await ownerDb
    .delete(organizations)
    .where(
      and(
        isNotNull(organizations.deletedGraceUntil),
        sql`${organizations.deletedGraceUntil} <= ${now}`,
      ),
    )
    .returning({ id: organizations.id });

  return removed.map((row) => row.id);
}
