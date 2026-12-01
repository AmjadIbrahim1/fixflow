import { EXPORT_RESOURCES, type ExportResource } from '@fixflow/db';
import { AppError } from '@fixflow/shared';
import { Router } from 'express';
import { z } from 'zod';

import { asyncHandler } from '../../lib/async-handler.js';
import { parseParam, parseQuery } from '../../lib/validate.js';
import { getTenantScope } from '../../middleware/auth-context.js';
import { requirePermission } from '../../middleware/require-permission.js';
import { requireTenant } from '../../middleware/require-tenant.js';

import type { SessionCookie } from '../auth/session-cookie.js';
import type { MembershipService } from '../memberships/service.js';
import type { DashboardService } from './dashboard.js';
import type { CsvExportService } from './export-csv.js';

/**
 * Reports over HTTP (P9-T1, extended in P9-T3).
 *
 * The dashboard is operations data: it names other people's requests, counts work
 * that is late, and ranks technicians by load. `report.view` is the permission the
 * catalogue already reserves for exactly that, so a resident never reaches it —
 * the tenant guard runs first (identity, membership, tenant), then the permission
 * guard refuses.
 *
 * The exports share the guard because they are the same data in a different shape.
 * A resident *does* get an export, of their own rows only — the service applies
 * `request.view_all` the way the list does. That is why the export routes are
 * **not** behind `report.view`: refusing a resident their own data would be the
 * wrong refusal, and the service already answers the right question.
 */
export interface ReportsRouterOptions {
  cookie: SessionCookie;
  members: MembershipService;
}

/** The filters an export honours — the queue's, minus paging. */
const exportQuerySchema = z
  .object({
    status: z.string().max(40).optional(),
    priority: z.string().max(40).optional(),
    categoryId: z.string().uuid().optional(),
    unitId: z.string().uuid().optional(),
    propertyId: z.string().uuid().optional(),
    requesterId: z.string().uuid().optional(),
    mine: z
      .enum(['true', 'false'])
      .optional()
      .transform((value) => value === 'true'),
    q: z.string().trim().min(1).max(80).optional(),
    from: z.string().datetime().optional(),
    to: z.string().datetime().optional(),
  })
  .strict();

const resourceSchema = z.enum(EXPORT_RESOURCES);

const FILENAME_HEADER = 'Content-Disposition';

/**
 * An export key is `exports/<tenant>/<resource>-<timestamp>.csv`.
 *
 * Bounded and constrained rather than a free string: the key reaches a storage
 * driver, and the driver's containment check is the second line of defence — the
 * first is not accepting a path shape it never produced.
 */
const exportKeySchema = z
  .string()
  .min(1)
  .max(300)
  .regex(/^exports\/[0-9a-f-]{36}\/[A-Za-z0-9._-]+\.csv$/);

const exportSignatureQuerySchema = z
  .object({ expires: z.coerce.number().int(), signature: z.string().min(1).max(200) })
  .strict();

export function createReportsRouter(
  service: DashboardService,
  options: ReportsRouterOptions & { exports?: CsvExportService },
): Router {
  const router = Router({ mergeParams: true });
  const tenantGuard = requireTenant(options.members, {
    cookie: options.cookie,
    param: 'organizationId',
  });

  router.get(
    '/dashboard',
    tenantGuard,
    requirePermission('report.view'),
    asyncHandler(async (req, res) => {
      res.status(200).json(await service.get(getTenantScope(req)));
    }),
  );

  if (options.exports !== undefined) {
    const exports = options.exports;

    /**
     * The inline download.
     *
     * `GET`, because it has no side effect and a browser must be able to follow it
     * with a session cookie. The cap is the service's: above it, the answer is
     * `413` naming the job endpoint, not a truncated file that looks complete.
     */
    router.get(
      /**
       * `:resource.csv` is not a valid Express 5 pattern — path-to-regexp v8 dropped
       * a static suffix after a parameter — so the whole segment arrives as `file`
       * and the extension is stripped here. A `.csv` URL is what a browser and a
       * spreadsheet expect from a download, so the shape is kept.
       */
      '/exports/:file',
      tenantGuard,
      asyncHandler(async (req, res) => {
        const resource = parseResourceFile(req.params['file']);
        const filters = parseQuery(exportQuerySchema, req.query);

        const result = await exports.inline(getTenantScope(req), resource, filters);

        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader(FILENAME_HEADER, `attachment; filename="${result.filename}"`);
        // No `Cache-Control: public`: the file is one tenant's data, and a shared
        // cache holding it is the bug this header prevents.
        res.setHeader('Cache-Control', 'no-store');
        res.status(200).end(result.body);
      }),
    );

    /**
     * The stored export.
     *
     * `202` with the signed link, because the caller asked for the file and the
     * file is what the link serves. A producer that instead queued a job and
     * returned `202 { queued: true }` would make the caller poll, and the worker
     * exists to keep slow work off the request path — not to add a round trip to
     * work that already fits.
     */
    router.post(
      '/exports/:resource/csv',
      tenantGuard,
      asyncHandler(async (req, res) => {
        const resource = parseResource(parseParam(z.string().max(40), req.params['resource']));
        const filters = parseQuery(exportQuerySchema, req.body ?? {});

        const result = await exports.store(getTenantScope(req), resource, filters);

        if (result.kind === 'queued') {
          /**
           * The file is too large to build in a request. `202` and a mail when it
           * exists (edge Q95) — not a `413` that leaves the caller with nothing to
           * do, and not a request handler that spends the export's duration.
           */
          res.status(202).json({
            export: { kind: 'queued', jobId: result.jobId, rowCount: result.rowCount },
          });
          return;
        }

        res.status(202).json({
          export: {
            kind: result.kind,
            filename: result.filename,
            /**
             * The storage key is returned as well as the URL.
             *
             * The URL is what a person clicks; the key is what makes the record
             * checkable — a support question "was that export ever written?" is
             * answered from it, and a test can prove the file exists without
             * guessing a filename from a timestamp.
             */
            storageKey: result.storageKey,
            url: result.url,
            expiresAt: result.expiresAt.toISOString(),
            rowCount: result.rowCount,
          },
        });
      }),
    );
  }

  return router;
}

/**
 * Redeems a stored export's signed link.
 *
 * Mounted at the API root, not under an organization, because it is opened by
 * following a URL from an email — no session cookie, no tenant in the path. The
 * signature is the authority: it is checked against the key and the expiry, so a
 * client cannot extend the window by editing the query string.
 */
export function createExportDownloadRouter(exports: CsvExportService): Router {
  const router = Router();

  router.get(
    '/exports/raw/:key',
    asyncHandler(async (req, res) => {
      const key = parseParam(exportKeySchema, req.params['key']);
      const { expires, signature } = parseQuery(exportSignatureQuerySchema, req.query);

      const file = await exports.resolveSigned(key, expires, signature);
      if (file === null) {
        res.status(403).json({
          error: { code: 'FORBIDDEN', message: 'The link has expired or is not valid.' },
        });
        return;
      }

      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(FILENAME_HEADER, `attachment; filename="${file.filename}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).end(Buffer.from(file.body, 'utf8'));
    }),
  );

  return router;
}

/**
 * Reads `requests.csv` into `requests`.
 *
 * The extension is required for the download shape and stripped here; anything
 * else is a resource the exporter never produces, which is a missing route (404)
 * rather than a malformed request (400) — the URL names a document that does not
 * exist.
 */
function parseResourceFile(value: string | string[] | undefined): ExportResource {
  const raw = Array.isArray(value) ? value[0] : value;
  const withoutExtension = raw?.endsWith('.csv') === true ? raw.slice(0, -4) : null;
  return parseResource(withoutExtension ?? undefined);
}

/** Rejects a resource the exporter does not produce, as a 404 rather than a 400. */
function parseResource(value: string | undefined): ExportResource {
  const parsed = resourceSchema.safeParse(value);
  if (!parsed.success) {
    throw new AppError('NOT_FOUND', 404, 'That export does not exist.');
  }
  return parsed.data;
}
