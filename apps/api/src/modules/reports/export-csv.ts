import {
  buildExportFilters,
  countRequestExport,
  countWorkOrderExport,
  decodeExportCursor,
  encodeExportCursor,
  readRequestExportBatch,
  readWorkOrderExportBatch,
  type Database,
  type ExportFilters,
  type ExportResource,
  type ExportScope,
  type ResolvedExportFilters,
} from '@fixflow/db';
import { MAX_EXPORT_ROWS, AppError, exportHeader, exportLine } from '@fixflow/shared';

import type { StorageDriver } from '../../lib/storage.js';
import type { TenantScope } from '../../lib/tenant-scope.js';

/**
 * CSV exports (P9-T3, edge cases Q95/Q96).
 *
 * Two shapes, one rule set:
 *
 *  - **Inline.** Up to the row cap, the CSV is streamed from the response with the
 *    list's own filters. No job, no storage, no email — an export that fits in a
 *    request should not cost a round trip through Redis.
 *  - **Stored + mailed.** The same file written to object storage and handed out
 *    through a short-lived signed link (edge Q95). The worker owns the write so a
 *    large export never blocks a request handler.
 *
 * ## What is deliberately shared with the list
 *
 * The visibility decision (`buildExportFilters`) and the filters themselves are the
 * queue's, imported rather than re-implemented. An export is the whole tenant's
 * data in one file: a second implementation of "which rows may I see" is where the
 * leak lives, and it would be invisible in a test that only checked counts.
 *
 * ## What is deliberately not here
 *
 * Formula escaping lives in `@fixflow/shared` and applies at write time only
 * (Q96). Doing it here, once, means the worker and the inline path cannot escape
 * differently — and doing it at rest would corrupt the resident's title to protect
 * one output format.
 */

/** How long a mailed export link stays valid (edge Q95: "short-lived"). */
export const EXPORT_LINK_TTL_SECONDS = 15 * 60;

export interface CsvExportServiceOptions {
  db: Database;
  storage: StorageDriver;
  /**
   * Enqueues the background export (edge Q95).
   *
   * Optional so the inline tests need no queue; the stored path refuses to build a
   * file over the cap without it rather than doing the work in the request.
   */
  enqueue?: (payload: {
    tenantId: string;
    requestedBy: string;
    resource: ExportResource;
    scopeToMember: string | null;
    filters: ExportFilters;
  }) => Promise<string>;
  /** Overridable so the cap test does not have to seed 100 000 rows. */
  maxRows?: number;
  /** Overridable so the link-expiry test owns its clock. */
  now?: () => Date;
}

/** What the route hands back for the inline path. */
export interface InlineExport {
  kind: 'inline';
  filename: string;
  /** The whole file. Callers stream it; the service does not touch the response. */
  body: string;
  rowCount: number;
}

/** What the route hands back for the stored path. */
export interface StoredExport {
  kind: 'stored';
  filename: string;
  storageKey: string;
  /** Short-lived and signed; the caller may download it without a session. */
  url: string;
  expiresAt: Date;
  rowCount: number;
}

/**
 * A stored export too large to build in the request, handed to the worker.
 *
 * Distinct from `StoredExport` so the route does not have to guess from a missing
 * key: `kind: 'queued'` is the honest answer to "where is my file" — in the queue,
 * and a mail will carry a link when it exists.
 */
export interface QueuedExport {
  kind: 'queued';
  jobId: string;
  rowCount: number;
}

export type ExportResult = StoredExport | QueuedExport;

/** `requests` → `requests.csv`; the download name is a separate concern from the key. */
function filenameFor(resource: ExportResource, now: Date): string {
  const stamp = now.toISOString().slice(0, 19).replaceAll(':', '-');
  return `${resource}-${stamp}.csv`;
}

/**
 * Builds the whole file for a small export.
 *
 * Batched rather than one `select`: the batch boundary is the same keyset the
 * stored path uses, so the two shapes cannot produce different files for the same
 * filters. The cap is enforced **here as well as** in the count, because a row
 * inserted between the count and the first batch would otherwise slip past a check
 * that had already passed.
 */
async function buildInline(
  options: CsvExportServiceOptions,
  resource: ExportResource,
  scope: ExportScope,
  filters: ExportFilters,
): Promise<InlineExport> {
  const maxRows = options.maxRows ?? MAX_EXPORT_ROWS;
  const resolved = buildExportFilters(scope, filters);
  const now = options.now?.() ?? new Date();

  // Two loops rather than one generic loop: the two row shapes share only `id` and
  // `createdAt`, and a union-typed body is how a work-order row ends up in a
  // request column. Each branch is a few lines and neither can read the other's
  // fields by accident.
  const lines: string[] = [];
  let rows = 0;
  let cursor: string | null = null;

  if (resource === 'requests') {
    for (;;) {
      const batch = await readRequestExportBatch(
        options.db,
        scope,
        resolved,
        cursor === null ? null : decodeExportCursor(cursor),
      );

      for (const row of batch.rows) {
        rows += 1;
        assertWithinCap(rows, maxRows);
        lines.push(exportLine('requests', row));
      }

      if (!batch.hasMore) break;
      const last = batch.rows.at(-1);
      if (last === undefined) break;
      cursor = encodeExportCursor(last.createdAt, last.id);
    }
  } else {
    for (;;) {
      const batch = await readWorkOrderExportBatch(
        options.db,
        scope,
        resolved,
        cursor === null ? null : decodeExportCursor(cursor),
      );

      for (const row of batch.rows) {
        rows += 1;
        assertWithinCap(rows, maxRows);
        lines.push(exportLine('work-orders', row));
      }

      if (!batch.hasMore) break;
      const last = batch.rows.at(-1);
      if (last === undefined) break;
      cursor = encodeExportCursor(last.createdAt, last.id);
    }
  }

  const header = exportHeader(resource);

  return {
    kind: 'inline',
    filename: filenameFor(resource, now),
    body: header + lines.join(''),
    rowCount: rows,
  };
}

/**
 * The cap, enforced while building.
 *
 * Checked per row rather than once before the loop because a row inserted between
 * the caller's count and this build would otherwise exceed it silently — the count
 * protects the caller from waiting, this protects the file from being cut short.
 */
function assertWithinCap(rows: number, maxRows: number): void {
  if (rows <= maxRows) return;
  throw new AppError(
    'EXPORT_TOO_LARGE',
    413,
    `The export is larger than ${maxRows} rows. Request it as a background job instead.`,
  );
}

/**
 * Writes the file to storage and returns its signed link.
 *
 * The key is namespaced by tenant **and** by resource: a link is a capability, and
 * a key that another tenant could guess would make the signature the only thing
 * between two tenants' files.
 */
async function buildStored(
  options: CsvExportServiceOptions,
  resource: ExportResource,
  scope: ExportScope,
  filters: ExportFilters,
): Promise<StoredExport> {
  const inline = await buildInline(options, resource, scope, filters);
  const now = options.now?.() ?? new Date();
  const key = `exports/${scope.tenantId}/${resource}-${now.getTime()}.csv`;

  await options.storage.put(key, Buffer.from(inline.body, 'utf8'));
  const signed = options.storage.signedUrl(key, EXPORT_LINK_TTL_SECONDS);

  return {
    kind: 'stored',
    filename: inline.filename,
    storageKey: key,
    url: signed.url,
    expiresAt: signed.expiresAt,
    rowCount: inline.rowCount,
  };
}

/**
 * The export service.
 *
 * `inline` and `store` are separate methods rather than a boolean, so the route
 * states which behaviour the caller asked for and a caller cannot get the stored
 * path by accident: it writes to storage, which is a side effect a GET-like action
 * must not have.
 */
export class CsvExportService {
  constructor(private readonly options: CsvExportServiceOptions) {}

  /** The row count that decides between inline and stored. */
  async count(
    scope: TenantScope,
    resource: ExportResource,
    filters: ExportFilters,
  ): Promise<number> {
    const exportScopeValue = exportScope(scope);
    const resolved = buildExportFilters(exportScopeValue, filters);

    return resource === 'requests'
      ? countRequestExport(this.options.db, exportScopeValue, resolved)
      : countWorkOrderExport(this.options.db, exportScopeValue, resolved);
  }

  async inline(
    scope: TenantScope,
    resource: ExportResource,
    filters: ExportFilters = {},
  ): Promise<InlineExport> {
    return buildInline(this.options, resource, exportScope(scope), filters);
  }

  /**
   * Builds the file, or queues the job when it is too large to build here.
   *
   * The count comes first, and it is the whole reason this method is not just
   * `buildStored`: without it a resident with a six-figure queue would occupy a
   * request handler for the length of the export and then be told it was refused —
   * the worst of both. Above the cap the caller gets `202 queued` and a mail when
   * the file exists (edge Q95), which is the shape the plan asks for.
   */
  async store(
    scope: TenantScope,
    resource: ExportResource,
    filters: ExportFilters = {},
  ): Promise<ExportResult> {
    const maxRows = this.options.maxRows ?? MAX_EXPORT_ROWS;
    const total = await this.count(scope, resource, filters);

    if (total > maxRows) {
      const enqueue = this.options.enqueue;
      if (enqueue === undefined) {
        // No producer is a wiring fact the caller deserves to hear, not a silent
        // 413 for a file that was never going to be built either way.
        throw new AppError(
          'EXPORT_TOO_LARGE',
          413,
          `The export is larger than ${maxRows} rows and background exports are not configured.`,
        );
      }

      const resolved = buildExportFilters(exportScope(scope), filters);
      const jobId = await enqueue({
        tenantId: scope.tenantId,
        requestedBy: scope.membershipId,
        resource,
        scopeToMember: resolved.scopeToMember,
        filters: withoutScope(resolved),
      });

      return { kind: 'queued', jobId, rowCount: total };
    }

    return buildStored(this.options, resource, exportScope(scope), filters);
  }

  /**
   * Reads the file behind a signed link, or `null` if the link does not hold.
   *
   * The driver verifies its own signature: the API does not know how a key is
   * signed, and a second implementation here would be a second place for the
   * expiry rule to disagree with the one that minted the link. A driver that
   * cannot verify (a future R2 driver letting the object store check instead)
   * answers `null` here, and the route refuses — failing closed.
   */
  async resolveSigned(
    key: string,
    expires: number,
    signature: string,
  ): Promise<{ filename: string; body: string } | null> {
    /**
     * The driver verifies its own signature: the API does not know how a key is
     * signed, and a second implementation here would be a second place for the
     * expiry rule to disagree with the one that minted the link. A driver that
     * cannot verify (a future R2 driver letting the object store check instead)
     * answers `null` — failing closed, because a link nobody checked is a link.
     */
    if (this.options.storage.verify?.(key, expires, signature) !== true) return null;

    const bytes = await this.options.storage.get(key);
    if (bytes === null) return null;

    // The filename is the key's last segment: it already carries the resource and
    // the timestamp, so the download is self-describing without a metadata row.
    const filename = key.split('/').at(-1) ?? 'export.csv';
    return { filename, body: Buffer.from(bytes).toString('utf8') };
  }
}

/**
 * The filters as the job carries them.
 *
 * `scopeToMember` is stripped because the payload already has it as its own field:
 * a job that carried the same decision in two places could be edited to disagree
 * with itself, and only one of the two would be read.
 */
function withoutScope(resolved: ResolvedExportFilters): ExportFilters {
  const { scopeToMember: _scopeToMember, ...filters } = resolved;
  return filters;
}

/**
 * The service's view of a caller: the tenant, the membership, and whether the
 * whole tenant is visible.
 *
 * `request.view_all` is the single condition, because the export is a request
 * export first. The work-order path sees orders through the same flag: a
 * dispatcher who may read the queue may read its orders.
 */
function exportScope(scope: TenantScope): ExportScope {
  return {
    tenantId: scope.tenantId,
    membershipId: scope.membershipId,
    seesEverything: scope.permissions.has('request.view_all'),
  };
}
