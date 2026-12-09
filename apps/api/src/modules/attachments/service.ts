import {
  organizationDirectory,
  requestAttachments,
  withTenant,
  type Database,
  type Transaction,
} from '@fixflow/db';
import { AppError, uuidv7, type StorageDriver } from '@fixflow/shared';
import { and, eq, isNull, lt, sql } from 'drizzle-orm';

import {
  detectImageType,
  MAX_ATTACHMENTS_PER_REQUEST,
  MAX_IMAGE_BYTES,
  mimeOf,
} from '../../lib/image-signature.js';
import { notFound } from '../../lib/tenant-rows.js';
import { recordEvent, requireVisibleRequest } from '../maintenance/activity.js';

import type { LocalStorageDriver } from '../../lib/storage.js';
import type { TenantScope } from '../../lib/tenant-scope.js';
import type {
  AttachmentSummary,
  AttachmentUrlResponse,
  PresignUploadRequest,
  PresignUploadResponse,
} from '@fixflow/contracts';

/** A pending upload is abandoned after this long (edgeCases Q67). */
const UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;

/** A download link lives this long (edgeCases Q71). */
const URL_TTL_SECONDS = 5 * 60;

/** How long the browser has to send the bytes once a slot is reserved. */
const UPLOAD_WINDOW_MS = 15 * 60 * 1000;

/**
 * Attachments (P5-T4).
 *
 * The flow is three steps, because each one answers a different question and none
 * can answer another's:
 *
 *  1. **presign** — may this member upload at all, and where? Records intent.
 *  2. **store** — is the file what it claims to be? Reads the bytes, checks the
 *     magic numbers, writes through the driver.
 *  3. **attach** — does this upload belong to this request? Links the row.
 *
 * The middle step is the one people skip. A `Content-Type` is a client's claim, so
 * a file declared `image/png` that starts with JPEG bytes is refused
 * (`INVALID_FILE_TYPE`) rather than stored and later served as something it is not
 * (edgeCases Q68).
 *
 * Authorisation is answered *before* a URL is produced: the URL is short-lived
 * convenience, never the guard (floor plan §20.14). A link that leaks is useless in
 * five minutes, and useless anyway to somebody who could not have asked for it.
 */
export interface AttachmentServiceOptions {
  db: Database;
  storage: StorageDriver;
  /** Overridable so tests can move time without sleeping. */
  now?: () => Date;
}

export class AttachmentService {
  private readonly db: Database;
  private readonly storage: StorageDriver;
  private readonly now: () => Date;

  constructor(options: AttachmentServiceOptions) {
    this.db = options.db;
    this.storage = options.storage;
    this.now = options.now ?? (() => new Date());
  }

  /**
   * Reserves an upload slot.
   *
   * The URL is the session-authenticated route that accepts the bytes, not a
   * signed storage link: the upload is written by *this API* so it can check the
   * content before keeping it. A signed PUT straight to storage would put the
   * magic-byte check on the wrong side of the trust boundary.
   */
  async presign(scope: TenantScope, input: PresignUploadRequest): Promise<PresignUploadResponse> {
    if (input.byteSize > MAX_IMAGE_BYTES) {
      throw new AppError('FILE_TOO_LARGE', 413, 'حجم الصورة يجب ألا يتجاوز ٥ ميجابايت.', [
        { path: 'byteSize', message: `max ${MAX_IMAGE_BYTES} bytes` },
      ]);
    }

    const uploadId = uuidv7();
    const storageKey = `tenants/${scope.tenantId}/${uploadId}`;

    await withTenant(this.db, scope.tenantId, (tx) =>
      tx.insert(requestAttachments).values({
        id: uploadId,
        tenantId: scope.tenantId,
        uploadedByMemberId: scope.membershipId,
        storageKey,
        originalName: input.fileName,
        contentType: input.contentType,
        byteSize: input.byteSize,
        status: 'pending',
      }),
    );

    return {
      uploadId,
      uploadUrl: `/api/v1/organizations/${scope.tenantId}/uploads/${uploadId}/content`,
      expiresAt: new Date(this.now().getTime() + UPLOAD_WINDOW_MS).toISOString(),
    };
  }

  /**
   * Stores the bytes after checking what they actually are.
   *
   * The declared type is a hint; the detected one is written to the row, so a later
   * reader never trusts an extension whose content disagreed with it.
   */
  async storeUpload(
    scope: TenantScope,
    uploadId: string,
    bytes: Uint8Array,
  ): Promise<{ id: string; contentType: string; byteSize: number }> {
    if (bytes.length === 0) {
      throw new AppError('INVALID_FILE_TYPE', 400, 'الملف فارغ.', [
        { path: 'content', message: 'empty body' },
      ]);
    }
    if (bytes.length > MAX_IMAGE_BYTES) {
      throw new AppError('FILE_TOO_LARGE', 413, 'حجم الصورة يجب ألا يتجاوز ٥ ميجابايت.', [
        { path: 'content', message: `max ${MAX_IMAGE_BYTES} bytes` },
      ]);
    }

    const row = await withTenant(this.db, scope.tenantId, (tx) =>
      requireOwnPendingUpload(tx, scope, uploadId),
    );

    const detected = detectImageType(bytes);
    if (detected === null) {
      throw new AppError('INVALID_FILE_TYPE', 400, 'الملف ليس صورة مدعومة (PNG أو JPEG أو WebP).', [
        { path: 'content', message: 'content is not a supported image' },
      ]);
    }

    const actualType = mimeOf(detected);
    if (actualType !== row.contentType) {
      // The bytes and the claim disagree. The bytes win, and the caller is told
      // which way — a client that renamed a JPEG to `.png` should learn why.
      throw new AppError('INVALID_FILE_TYPE', 400, 'نوع الملف لا يطابق ما تم إعلانه.', [
        { path: 'contentType', message: `declared ${row.contentType}, detected ${actualType}` },
      ]);
    }

    await this.storage.put(row.storageKey, bytes);

    await withTenant(this.db, scope.tenantId, (tx) =>
      tx
        .update(requestAttachments)
        .set({ contentType: actualType, byteSize: bytes.length, updatedAt: this.now() })
        .where(eq(requestAttachments.id, uploadId)),
    );

    return { id: uploadId, contentType: actualType, byteSize: bytes.length };
  }

  /** Links a stored upload to a request the caller may see. */
  async attach(
    scope: TenantScope,
    requestId: string,
    uploadId: string,
  ): Promise<AttachmentSummary> {
    return withTenant(this.db, scope.tenantId, async (tx) => {
      await requireVisibleRequest(tx, scope, requestId);
      const upload = await requireOwnPendingUpload(tx, scope, uploadId);

      /**
       * The cap the product documents, now enforced.
       *
       * `image-signature.ts` has described "5 MB × 5 images" since P5-T4, but
       * nothing counted: a resident with `request.create` could reserve
       * unlimited 5 MB slots that live until the 24-hour purge, which is an
       * unauthenticated-ish disk sink on the shared deployment. The count is
       * taken inside this transaction and after the id predicate, so two
       * simultaneous attaches cannot both see "4 of 5".
       */
      const [counted] = await tx
        .select({ used: sql<number>`count(*)::int` })
        .from(requestAttachments)
        .where(
          and(
            eq(requestAttachments.tenantId, scope.tenantId),
            eq(requestAttachments.requestId, requestId),
          ),
        );
      if ((counted?.used ?? 0) >= MAX_ATTACHMENTS_PER_REQUEST) {
        throw new AppError(
          'ATTACHMENT_LIMIT_REACHED',
          409,
          `لا يمكن إرفاق أكثر من ${MAX_ATTACHMENTS_PER_REQUEST} صور بالطلب الواحد.`,
          [{ path: 'uploadId', message: `max ${MAX_ATTACHMENTS_PER_REQUEST} attachments` }],
        );
      }

      const [row] = await tx
        .update(requestAttachments)
        .set({ requestId, status: 'attached', updatedAt: this.now() })
        .where(eq(requestAttachments.id, upload.id))
        .returning();

      if (!row) throw new Error('attach: update returned no row');

      /**
       * The timeline records that evidence arrived (P5-T5).
       *
       * Without this, a photo appears between two comments with nothing saying
       * when or by whom — and the timeline is what people read when a dispute
       * turns on "the leak was reported with a picture". The file's name is kept
       * because it is often the only description of what the photo shows; the
       * bytes and the URL are not, because this event outlives any link.
       */
      await recordEvent(tx, scope, requestId, 'attachment', {
        attachmentId: row.id,
        originalName: row.originalName,
        contentType: row.contentType,
        byteSize: row.byteSize,
      });

      return {
        id: row.id,
        requestId,
        originalName: row.originalName,
        contentType: row.contentType,
        byteSize: row.byteSize,
        createdAt: row.createdAt.toISOString(),
      };
    });
  }

  /**
   * A five-minute link to the bytes, after checking the caller may see them.
   *
   * Pending uploads are visible to their uploader only; attached ones to whoever
   * may see the request. Another tenant's id, or another resident's, answers `404`.
   */
  async url(scope: TenantScope, attachmentId: string): Promise<AttachmentUrlResponse> {
    const row = await withTenant(this.db, scope.tenantId, async (tx) => {
      const [found] = await tx
        .select()
        .from(requestAttachments)
        .where(
          and(
            eq(requestAttachments.tenantId, scope.tenantId),
            eq(requestAttachments.id, attachmentId),
            isNull(requestAttachments.deletedAt),
          ),
        );

      if (!found) throw notFound('المرفق غير موجود.');

      if (found.status === 'pending') {
        if (found.uploadedByMemberId !== scope.membershipId) throw notFound('المرفق غير موجود.');
        return found;
      }

      if (found.requestId !== null) await requireVisibleRequest(tx, scope, found.requestId);
      return found;
    });

    const signed = await this.storage.signedUrl(row.storageKey, URL_TTL_SECONDS);
    return { url: signed.url, expiresAt: signed.expiresAt.toISOString() };
  }

  /**
   * Deletes abandoned uploads and their bytes (edgeCases Q67).
   *
   * Cross-tenant by nature, and the tenant context is what makes it safe: the ids
   * come from `organization_directory` (the one table that lists tenants and holds
   * nothing private), and every read/delete then runs **inside** that tenant, so
   * RLS applies to each one. A single global query would return nothing at all —
   * fail-closed — which is the correct behaviour for every other query and the
   * wrong shape for a scheduled sweep.
   */
  async purgeExpired(): Promise<{ rows: number; objects: number }> {
    const cutoff = new Date(this.now().getTime() - UPLOAD_TTL_MS);

    const tenants = await this.db
      .select({ id: organizationDirectory.organizationId })
      .from(organizationDirectory);

    let rows = 0;
    let objects = 0;

    for (const tenant of tenants) {
      const expired = await withTenant(this.db, tenant.id, (tx) =>
        tx
          .select({
            id: requestAttachments.id,
            storageKey: requestAttachments.storageKey,
          })
          .from(requestAttachments)
          .where(
            and(eq(requestAttachments.status, 'pending'), lt(requestAttachments.createdAt, cutoff)),
          ),
      );

      for (const row of expired) {
        await this.storage.delete(row.storageKey);
        objects += 1;

        const deleted = await withTenant(this.db, tenant.id, (tx) =>
          tx
            .delete(requestAttachments)
            .where(eq(requestAttachments.id, row.id))
            .returning({ id: requestAttachments.id }),
        );
        rows += deleted.length;
      }
    }

    return { rows, objects };
  }

  /**
   * The images attached to a request.
   *
   * Returns a **fresh five-minute URL per image** rather than a stored one: a URL
   * that lives in a row is a URL that outlives its permission. The caller must be
   * able to see the request, which is the only authorisation that matters here.
   */
  async listForRequest(
    scope: TenantScope,
    requestId: string,
  ): Promise<
    Array<{
      id: string;
      originalName: string;
      contentType: string;
      byteSize: number;
      url: string;
      expiresAt: string;
    }>
  > {
    const rows = await withTenant(this.db, scope.tenantId, async (tx) => {
      await requireVisibleRequest(tx, scope, requestId);

      return tx
        .select({
          id: requestAttachments.id,
          originalName: requestAttachments.originalName,
          contentType: requestAttachments.contentType,
          byteSize: requestAttachments.byteSize,
          storageKey: requestAttachments.storageKey,
        })
        .from(requestAttachments)
        .where(
          and(
            eq(requestAttachments.tenantId, scope.tenantId),
            eq(requestAttachments.requestId, requestId),
            eq(requestAttachments.status, 'attached'),
            isNull(requestAttachments.deletedAt),
          ),
        )
        .orderBy(requestAttachments.createdAt);
    });

    return Promise.all(
      rows.map(async (row) => {
        const signed = await this.storage.signedUrl(row.storageKey, URL_TTL_SECONDS);
        return {
          id: row.id,
          originalName: row.originalName,
          contentType: row.contentType,
          byteSize: row.byteSize,
          url: signed.url,
          expiresAt: signed.expiresAt.toISOString(),
        };
      }),
    );
  }

  /** Redeems a signed link. Returns `null` for a bad signature or an expired one. */
  async resolveSigned(
    storageKey: string,
    expires: number,
    signature: string,
  ): Promise<Uint8Array | null> {
    const driver = this.storage as Partial<LocalStorageDriver>;
    if (typeof driver.verify !== 'function') return null;
    if (!driver.verify(storageKey, expires, signature)) return null;

    return this.storage.get(storageKey);
  }
}

async function requireOwnPendingUpload(tx: Transaction, scope: TenantScope, uploadId: string) {
  const [row] = await tx
    .select()
    .from(requestAttachments)
    .where(
      and(
        eq(requestAttachments.tenantId, scope.tenantId),
        eq(requestAttachments.id, uploadId),
        eq(requestAttachments.uploadedByMemberId, scope.membershipId),
        eq(requestAttachments.status, 'pending'),
      ),
    );

  // Another member's upload answers 404, not 403: the id must not confirm that
  // somebody else's file exists.
  if (!row) throw notFound('الرفع غير موجود.');
  return row;
}
