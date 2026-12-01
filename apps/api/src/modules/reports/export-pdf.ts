import {
  buildExportFilters,
  organizations,
  readRequestExportBatch,
  readWorkOrderExportBatch,
  withTenant,
  type Database,
  type ExportFilters,
  type ExportResource,
  type ExportScope,
} from '@fixflow/db';
import { AppError, DEFAULT_LOCALE, type Locale } from '@fixflow/shared';
import { eq } from 'drizzle-orm';

import { renderReportDocument } from './pdf-layout.js';

import type { PdfRenderer } from '../../lib/pdf-browser.js';
import type { TenantScope } from '../../lib/tenant-scope.js';

/**
 * Printable reports (P9-T4).
 *
 * The third shape of the same data: CSV is what a spreadsheet opens, and a PDF is
 * what a person hands to a technician or pins to a noticeboard. So this service
 * reads through **the export queries**, not a new ones: `buildExportFilters` is the
 * visibility rule, and a report that reimplemented it would be the one export that
 * leaks a tenant's queue. The difference between the shapes is how many rows are
 * worth printing and what the bytes are.
 *
 * ## Why the cap is much lower than the CSV's
 *
 * A hundred thousand rows in a spreadsheet is a file; a hundred thousand rows in a
 * PDF is a hundred thousand pages that take a browser a minute to lay out and no
 * one to read. Above the cap the answer is `413 EXPORT_TOO_LARGE` naming the CSV
 * route, because "narrow the filters, or take the spreadsheet" is the honest advice
 * and it points at something that exists.
 */

/** One printable report is a screenful of context, not a data dump. */
export const MAX_PDF_ROWS = 1_000;

export interface PdfExportServiceOptions {
  db: Database;
  /** The browser, behind an interface so the cap and scope tests need no Chromium. */
  renderer: PdfRenderer;
  /** Overridable so the cap test does not have to seed 1 001 rows. */
  maxRows?: number;
  /** Overridable so a filename assertion owns its clock. */
  now?: () => Date;
}

export interface PdfReport {
  filename: string;
  body: Uint8Array;
  rowCount: number;
}

export class PdfExportService {
  constructor(private readonly options: PdfExportServiceOptions) {}

  /**
   * Renders one report.
   *
   * The order matters: the rows are read (and refused when too many) before the
   * browser is touched, so an over-cap request never costs a page render.
   */
  async report(
    scope: TenantScope,
    resource: ExportResource,
    filters: ExportFilters = {},
    locale: Locale = DEFAULT_LOCALE,
  ): Promise<PdfReport> {
    const maxRows = this.options.maxRows ?? MAX_PDF_ROWS;
    const exportScopeValue = exportScopeOf(scope);
    const resolved = buildExportFilters(exportScopeValue, filters);

    const { rows, truncated } = await this.readRows(exportScopeValue, resource, resolved, maxRows);
    if (truncated) {
      throw new AppError(
        'EXPORT_TOO_LARGE',
        413,
        `A printed report is limited to ${maxRows} rows. Narrow the filters, or export the spreadsheet.`,
      );
    }

    const tenant = await this.tenant(exportScopeValue.tenantId);
    const now = this.options.now?.() ?? new Date();

    /**
     * What the header prints is **what was applied**, not what was asked: a
     * resident who names somebody else's `requesterId` gets their own rows, and a
     * sheet claiming otherwise would be lying about its own scope. `mine` is set
     * whenever the caller was scoped to themselves, whether they said so or not.
     */
    const shown: ExportFilters = { ...resolved, mine: resolved.scopeToMember !== null };

    const document = renderReportDocument({
      resource,
      locale,
      organizationName: tenant.name,
      timeZone: tenant.timeZone,
      generatedAt: now,
      rows,
      filters: shown,
    });

    const body = await this.options.renderer.render(document.html, {
      format: document.page.format,
      landscape: document.page.landscape,
      footerTemplate: document.footerTemplate,
    });

    return { filename: `${resource}-${stamp(now)}.pdf`, body, rowCount: rows.length };
  }

  /**
   * One batch, capped.
   *
   * `limit + 1` is what the batch reader already reads to answer "is there more",
   * so passing the cap as the limit turns that flag into the over-cap answer
   * without a second count statement and without holding the extra page of rows.
   */
  private async readRows(
    scope: ExportScope,
    resource: ExportResource,
    resolved: ReturnType<typeof buildExportFilters>,
    maxRows: number,
  ): Promise<{ rows: unknown[]; truncated: boolean }> {
    if (resource === 'requests') {
      const batch = await readRequestExportBatch(this.options.db, scope, resolved, null, maxRows);
      return { rows: batch.rows, truncated: batch.hasMore };
    }

    const batch = await readWorkOrderExportBatch(this.options.db, scope, resolved, null, maxRows);
    return { rows: batch.rows, truncated: batch.hasMore };
  }

  /** The name and zone the header prints, read inside the tenant's RLS context. */
  private async tenant(tenantId: string): Promise<{ name: string; timeZone: string }> {
    return withTenant(this.options.db, tenantId, async (tx) => {
      const [row] = await tx
        .select({ name: organizations.name, timeZone: organizations.timezone })
        .from(organizations)
        .where(eq(organizations.id, tenantId));

      // The RLS policy on `organizations` is `id = current_tenant`, so a valid scope
      // always finds its row; a missing one means the tenant is gone mid-request and
      // an empty header beats a crash on a report nobody can use anyway.
      return { name: row?.name ?? '', timeZone: row?.timeZone ?? 'Africa/Cairo' };
    });
  }
}

/** `requests-2026-12-01T10-00-00.pdf`, matching the CSV's naming. */
function stamp(now: Date): string {
  return now.toISOString().slice(0, 19).replaceAll(':', '-');
}

/**
 * The service's view of a caller.
 *
 * `request.view_all` is the single condition, exactly as the CSV service and the
 * list decide it: a report is a read of every row the caller may see.
 */
function exportScopeOf(scope: TenantScope): ExportScope {
  return {
    tenantId: scope.tenantId,
    membershipId: scope.membershipId,
    seesEverything: scope.permissions.has('request.view_all'),
  };
}
