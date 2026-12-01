import { EXPORT_RESOURCES } from '@fixflow/db';

import { defineProcessor, type WorkerProcessor } from '../processor.js';

import type { LogFn } from '../logger.js';
import type { Locale } from '@fixflow/shared';
import type { StorageDriver } from '@fixflow/shared/storage';

/**
 * The stored CSV export (P9-T3, edge Q95).
 *
 * The API streams a small export and answers `413` above the cap; this processor
 * is the other half of that refusal — the job that writes the file a person asked
 * for when it does not fit in a request. It exists so a hundred thousand rows
 * never occupy a request handler, and so the mail that announces the file is sent
 * by the process that already owns mail.
 *
 * ## The order of operations
 *
 * 1. **Resolve the recipient.** If the person who asked has since been removed,
 *    the job stops before writing anything: a file in storage nobody can be told
 *    about is a leak with no reader, and a link mailed to a dead account is noise.
 * 2. **Read and write.** One file, one key, under the tenant's own prefix.
 * 3. **Queue the mail.** Only after the object exists, because a link is only
 *    useful if following it works.
 *
 * ## Why the row reading is injected
 *
 * The query is the API's (`packages/db`) and the columns are a presentation
 * decision; both arrive through options so this processor is driven without a
 * database. The SQL is proved against PostgreSQL in the API's integration suite,
 * and the processor's own contract — write, then mail, never the reverse — is
 * proved here.
 */

/** One export row, as the caller's `line` turns it into CSV. */
export type ExportRow = Record<string, unknown>;

/** The resources with a column layout; mirrors `EXPORT_RESOURCES`. */
export type ExportResourceName = (typeof EXPORT_RESOURCES)[number];

/** What the processor needs from storage and the database, named so a test can fake them. */
export interface ExportStore {
  /**
   * The rows to write, already scoped to the tenant the job names.
   *
   * The scope is the payload's, not a default: the worker is a second process, not
   * a second opinion about who may see what.
   */
  read(request: ExportReadRequest): Promise<ExportRow[]>;
  write(key: string, body: string): Promise<void>;
  signedUrl(key: string): { url: string; expiresAt: Date };
}

/** The read a job asks for: the tenant, the caller's visibility, and their filters. */
export interface ExportReadRequest {
  tenantId: string;
  resource: ExportResourceName;
  /** The membership the export is limited to, or `null` for the whole tenant. */
  scopeToMember: string | null;
  filters: ExportJobFilters;
}

/** The filter fields a job may carry; mirrors the API's export query. */
export interface ExportJobFilters {
  status?: string | undefined;
  priority?: string | undefined;
  categoryId?: string | undefined;
  unitId?: string | undefined;
  propertyId?: string | undefined;
  requesterId?: string | undefined;
  q?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
}

export interface ExportRecipient {
  email: string;
  locale: Locale;
}

export interface ExportEmail {
  to: string;
  locale: Locale;
  data: Record<string, string>;
}

export interface ExportProcessorOptions {
  store: ExportStore;
  /** Hands one message to the email queue. Rejecting means "not delivered". */
  deliverEmail: (message: ExportEmail) => Promise<void>;
  /**
   * The person the file is for, or `null` when they no longer exist.
   *
   * Takes the tenant explicitly: a membership id is only meaningful inside a
   * tenant, and resolving it globally would be the one read in this package that
   * does not say which tenant it acts for.
   */
  resolveRecipient: (tenantId: string, memberId: string) => Promise<ExportRecipient | null>;
  /** The CSV header for a resource, in column order. */
  header: (resource: ExportResourceName) => string;
  /** One CSV line for a row. The escaping lives in `@fixflow/shared`. */
  line: (resource: ExportResourceName, row: ExportRow) => string;
  /** Overridable so a test owns the key's timestamp. */
  now?: () => Date;
  log?: LogFn;
}

/**
 * The worker's exports queue.
 *
 * `EXPORT_RESOURCES` is imported rather than re-listed: a resource the API can
 * export and the worker cannot is a job that dead-letters on the first request,
 * and the two lists would drift the first time one of them changed.
 */
export function createExportProcessor(options: ExportProcessorOptions): WorkerProcessor {
  const now = options.now ?? (() => new Date());

  return defineProcessor({
    queue: 'exports',
    name: 'export',
    async handle({ payload, jobId, attempt }) {
      if (!(EXPORT_RESOURCES as readonly string[]).includes(payload.resource)) {
        // A payload naming a resource with no exporter is a producer bug. Throwing
        // makes the retry policy spend its attempts and then dead-letter, which is
        // the record the bug deserves — writing an empty file would hide it.
        throw new Error(`exports: no exporter for resource "${payload.resource}"`);
      }

      const recipient = await options.resolveRecipient(payload.tenantId, payload.requestedBy);
      if (recipient === null) {
        options.log?.('export skipped: the requester is gone', {
          jobId,
          attempt,
          tenantId: payload.tenantId,
        });
        return;
      }

      const resource = payload.resource as ExportResourceName;
      const rows = await options.store.read({
        tenantId: payload.tenantId,
        resource,
        scopeToMember: payload.scopeToMember,
        filters: payload.filters,
      });
      const body =
        options.header(resource) + rows.map((row) => options.line(resource, row)).join('');

      const at = now();
      const key = `exports/${payload.tenantId}/${payload.resource}-${at.getTime()}.csv`;
      await options.store.write(key, body);

      // Only now: the link must resolve the moment it is read.
      const signed = options.store.signedUrl(key);
      await options.deliverEmail({
        to: recipient.email,
        locale: recipient.locale,
        data: {
          actionUrl: signed.url,
          // The sentence around this comes from the template in the recipient's
          // language; this names the resource and how many rows it holds.
          detail: `${payload.resource} · ${rows.length}`,
        },
      });

      options.log?.('export written', {
        jobId,
        attempt,
        tenantId: payload.tenantId,
        resource: payload.resource,
        rows: rows.length,
      });
    },
  });
}

/**
 * The storage half of the default wiring.
 *
 * The reader is deliberately **not** defaulted: it needs the database and the
 * tenant's visibility rule, which `main.ts` supplies. A default that wrote an empty
 * file would turn a wiring mistake into a silent empty export.
 */
export function createExportStorage(
  storage: StorageDriver,
  ttlSeconds = 15 * 60,
): {
  write: ExportStore['write'];
  signedUrl: ExportStore['signedUrl'];
} {
  return {
    async write(key, body) {
      await storage.put(key, Buffer.from(body, 'utf8'));
    },
    signedUrl(key) {
      return storage.signedUrl(key, ttlSeconds);
    },
  };
}
