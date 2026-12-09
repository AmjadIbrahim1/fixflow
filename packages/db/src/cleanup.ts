import { and, eq, isNotNull, isNull, lt, sql } from 'drizzle-orm';

import { invoices } from './schema/billing.js';
import { organizations } from './schema/organizations.js';
import { requestAttachments } from './schema/requests.js';
import { withTenant, type Database, type Transaction } from './tenant.js';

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

/**
 * Draft invoices that could own an orphan issue PDF for one tenant (P12-T2).
 *
 * A crash between the object-store `put` and the database commit leaves bytes at
 * the deterministic key while the row is still a draft with no snapshot columns.
 * Only drafts are candidates: an issued/paid/void invoice legitimately points at
 * its snapshot, and a draft with a committed key is not a shape the issue path
 * produces. The caller checks `storage.exists` for each key before deleting, so a
 * draft that never reached the upload is not touched.
 */
export async function findOrphanInvoiceCandidates(
  tx: Transaction,
  tenantId: string,
): Promise<{ id: string }[]> {
  return tx
    .select({ id: invoices.id })
    .from(invoices)
    .where(
      and(
        eq(invoices.tenantId, tenantId),
        eq(invoices.status, 'draft'),
        isNull(invoices.issuedPdfKey),
      ),
    );
}

/** The live tenants a retention sweep must visit. */ export async function listActiveTenantIds(
  ownerDb: Database,
): Promise<string[]> {
  const rows = await ownerDb
    .select({ id: organizations.id })
    .from(organizations)
    .where(sql`${organizations.deletedAt} is null`);

  return rows.map((row) => row.id);
}

/**
 * The tenants whose grace window has closed, read **before** the purge runs.
 *
 * `purgeExpiredOrganizations` deletes the rows, and once they are gone there is
 * no way to name their objects any more. The worker therefore asks this first,
 * empties the storage namespaces, and only then calls the delete — in that
 * order, because a file whose row is already gone is a file nobody can find
 * again (P10-T3).
 *
 * **Discovery needs a role that can see every tenant**, and this one does not
 * provide it by itself: `organizations` is `FORCE ROW LEVEL SECURITY`, so a
 * context-free read returns nothing for any role the policy applies to —
 * including the table owner. The local container runs as a superuser, which is
 * exactly how this can look correct in development and return an empty list on a
 * managed Postgres. P13-T4 owns the fix: a discovery role with `BYPASSRLS`. The
 * *delete* does not need it — `purgeOrganizations` sets the tenant per row.
 */
export async function listExpiredOrganizationIds(ownerDb: Database, now: Date): Promise<string[]> {
  const rows = await ownerDb
    .select({ id: organizations.id })
    .from(organizations)
    .where(
      and(
        isNotNull(organizations.deletedGraceUntil),
        sql`${organizations.deletedGraceUntil} <= ${now}`,
      ),
    );

  return rows.map((row) => row.id);
}

/**
 * The sandbox tenants whose expiry has passed (P13-T6, edge Q99).
 *
 * Read from `organizations.settings.sandbox.expiresAt` rather than from a column
 * or a second table: the demo expiry is demo configuration, and adding a column
 * would put a deployment concern in the tenant schema. `organizations` is one of
 * the five tables the cross-tenant discovery role may `SELECT`, so the worker can
 * find them without `BYPASSRLS`.
 *
 * A malformed setting (no `expiresAt`) is not expired: this sweep must never
 * delete a tenant because a JSON key is missing.
 */
export async function listExpiredSandboxOrganizationIds(
  ownerDb: Database,
  now: Date,
): Promise<string[]> {
  const rows = await ownerDb
    .select({ id: organizations.id })
    .from(organizations)
    .where(
      and(
        isNull(organizations.deletedAt),
        sql`${organizations.settings} -> 'sandbox' ->> 'expiresAt' is not null`,
        sql`(${organizations.settings} -> 'sandbox' ->> 'expiresAt')::timestamptz <= ${now}`,
      ),
    );

  return rows.map((row) => row.id);
}

/**
 * Every object key one tenant owns, for the purge to delete.
 *
 * Runs inside `withTenant`: the keys live in a tenant-owned table, and a
 * tenant-free read would return nothing at all. Both attached and soft-deleted
 * rows are listed — the tenant is leaving, so the retention rule that keeps a
 * deleted attachment for a month no longer applies to anybody.
 *
 * Stored exports are deliberately absent: they are written to
 * `exports/<tenantId>/…` with no row to enumerate them, so the driver's own
 * lifecycle rule owns those bytes. Guessing keys is not a purge.
 */
export async function tenantStorageKeys(tx: Transaction, tenantId: string): Promise<string[]> {
  const attachmentRows = await tx
    .select({ storageKey: requestAttachments.storageKey })
    .from(requestAttachments)
    .where(eq(requestAttachments.tenantId, tenantId));

  // An issued invoice PDF is named only by invoices.issued_pdf_key, and the
  // tenant cascade deletes that row. If this list omits it, the object is
  // unreachable forever — the purged tenant can never name its own bytes again.
  const invoiceRows = await tx
    .select({ storageKey: invoices.issuedPdfKey })
    .from(invoices)
    .where(and(eq(invoices.tenantId, tenantId), isNotNull(invoices.issuedPdfKey)));

  return [
    ...attachmentRows.map((row) => row.storageKey),
    ...invoiceRows.flatMap((row) => (row.storageKey === null ? [] : [row.storageKey])),
  ];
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
  return purgeOrganizations(ownerDb, await listExpiredOrganizationIds(ownerDb, now));
}

/**
 * Deletes the named organizations, and everything that cascades from them.
 *
 * Takes ids rather than a cutoff because the worker decides *which* expired
 * tenants are safe to remove: one whose stored objects could not be deleted is
 * postponed a sweep, and a `<= now` predicate here would remove it anyway —
 * leaving files nobody can ever name again (P10-T3).
 *
 * **One transaction per tenant, inside its own context.** A context-free
 * `delete from organizations` is filtered by `FORCE ROW LEVEL SECURITY` unless the
 * connection is a superuser or holds `BYPASSRLS`, and the deployment's owner role
 * is neither (the local container happens to be both, which is exactly how this
 * passes a test and fails on Neon). Setting the tenant makes the policy
 * `id = current_tenant` true for the row being removed, so the purge works for
 * every role the product documents.
 *
 * Every tenant table cascades from `organizations.id`, so this one delete is the
 * whole data purge.
 */
export async function purgeOrganizations(
  ownerDb: Database,
  ids: readonly string[],
): Promise<string[]> {
  const removed: string[] = [];

  for (const tenantId of ids) {
    const deleted = await withTenant(ownerDb, tenantId, async (tx) => {
      const rows = await tx
        .delete(organizations)
        .where(eq(organizations.id, tenantId))
        .returning({ id: organizations.id });
      return rows.length > 0;
    });

    if (deleted) removed.push(tenantId);
  }

  return removed;
}
