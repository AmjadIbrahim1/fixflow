import { z } from 'zod';

/**
 * Attachments (P5-T4).
 *
 * Two steps, because the browser uploads to storage and the *server* records the
 * metadata: `presign` reserves a row and returns where to put the bytes, then
 * `attach` links the finished upload to a request. The row exists between the two
 * steps so an upload that never finishes can be found and deleted (edgeCases Q67)
 * instead of becoming an orphan nobody knows about.
 */
export const ALLOWED_UPLOAD_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;

export const presignUploadRequestSchema = z
  .object({
    fileName: z.string().trim().min(1).max(200),
    contentType: z.enum(ALLOWED_UPLOAD_TYPES),
    byteSize: z
      .number()
      .int()
      .positive()
      .max(5 * 1024 * 1024),
  })
  .strict();

export const presignUploadResponseSchema = z.object({
  uploadId: z.string().uuid(),
  /** Where the browser PUTs the bytes; short-lived. */
  uploadUrl: z.string(),
  expiresAt: z.string().datetime(),
});

export const attachUploadRequestSchema = z
  .object({
    uploadId: z.string().uuid(),
  })
  .strict();

export const attachmentSummarySchema = z.object({
  id: z.string().uuid(),
  requestId: z.string().uuid(),
  originalName: z.string(),
  contentType: z.string(),
  byteSize: z.number().int(),
  createdAt: z.string().datetime(),
});

export const attachmentUrlResponseSchema = z.object({
  url: z.string(),
  /** Always five minutes or less from now (edgeCases Q71). */
  expiresAt: z.string().datetime(),
});

export type PresignUploadRequest = z.infer<typeof presignUploadRequestSchema>;
export type PresignUploadResponse = z.infer<typeof presignUploadResponseSchema>;
export type AttachUploadRequest = z.infer<typeof attachUploadRequestSchema>;
export type AttachmentSummary = z.infer<typeof attachmentSummarySchema>;
export type AttachmentUrlResponse = z.infer<typeof attachmentUrlResponseSchema>;
