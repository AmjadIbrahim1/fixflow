import {
  ALLOWED_UPLOAD_TYPES,
  attachUploadRequestSchema,
  attachmentSummarySchema,
  attachmentUrlResponseSchema,
  presignUploadRequestSchema,
  presignUploadResponseSchema,
} from '@fixflow/contracts';
import { z } from 'zod';

// Side-effect import: installs `.openapi()` on Zod before the calls below run.
import '../extend-zod.js';
import { ErrorEnvelope, registry } from '../registry-core.js';

/**
 * OpenAPI entries for attachments (P5-T4).
 *
 * The signed-download route (`GET /api/v1/uploads/raw/:key`) is deliberately **not**
 * documented here: it takes no request body, returns bytes rather than JSON, and is
 * never called by a client that reads this document — an `<img>` tag opens it. It is
 * described in the presign operation instead, where a client will look for it.
 */
const PresignUploadRequest = presignUploadRequestSchema.openapi('PresignUploadRequest', {
  description: `Allowed \`contentType\` values: ${ALLOWED_UPLOAD_TYPES.join(', ')}.`,
});
const PresignUploadResponse = presignUploadResponseSchema.openapi('PresignUploadResponse');
const AttachUploadRequest = attachUploadRequestSchema.openapi('AttachUploadRequest');
const AttachmentSummary = attachmentSummarySchema.openapi('AttachmentSummary');
const AttachmentUrlResponse = attachmentUrlResponseSchema.openapi('AttachmentUrlResponse');
const AttachmentParams = z
  .object({ organizationId: z.string().uuid(), attachmentId: z.string().uuid() })
  .openapi('AttachmentParams');

export function registerAttachmentPaths(): void {
  const errorResponse = (description: string) => ({
    description,
    content: { 'application/json': { schema: ErrorEnvelope } },
  });
  const ValidationError = errorResponse('The request did not satisfy the contract.');
  const GuardError = errorResponse('`FORBIDDEN`, `MEMBERSHIP_PENDING`, or `MEMBERSHIP_REJECTED`.');
  const NotFound = errorResponse('`NOT_FOUND`: no such row **that this caller may see**.');
  const NoSession = errorResponse('`SESSION_EXPIRED`: sign in again.');

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/uploads/presign',
    tags: ['Attachments'],
    summary: 'Reserve an upload slot',
    description:
      'Requires `request.create`. Creates a **pending** row and answers where to send the bytes: `PUT {uploadUrl}` with the raw image body. Nothing is kept until the bytes arrive and pass the content check, and a row that never receives bytes is deleted by the sweep after 24 hours (edgeCases Q67). The declared `contentType` is a hint — the bytes decide — and `byteSize` above 5 MB is refused here rather than after an upload.',
    security: [{ sessionCookie: [] }],
    request: {
      params: AttachmentParams.omit({ attachmentId: true }),
      body: { content: { 'application/json': { schema: PresignUploadRequest } } },
    },
    responses: {
      201: {
        description: 'A pending upload, and the URL that accepts its bytes.',
        content: { 'application/json': { schema: PresignUploadResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      413: errorResponse('`FILE_TOO_LARGE`: the declared size exceeds 5 MB.'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/maintenance-requests/{requestId}/attachments',
    tags: ['Attachments'],
    summary: 'Attach a stored upload to a request',
    description:
      'Requires `request.create`, and the request must be one the caller may see. Only the uploader’s own **pending** upload can be attached; somebody else’s id answers `404` rather than confirming it exists. After this call the row is `attached` and its bytes follow the request’s retention, not the orphan sweep.',
    security: [{ sessionCookie: [] }],
    request: {
      params: AttachmentParams.omit({ attachmentId: true }).extend({
        requestId: z.string().uuid(),
      }),
      body: { content: { 'application/json': { schema: AttachUploadRequest } } },
    },
    responses: {
      201: {
        description: 'The request now has the attachment.',
        content: { 'application/json': { schema: AttachmentSummary } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: NotFound,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/organizations/{organizationId}/attachments/{attachmentId}/url',
    tags: ['Attachments'],
    summary: 'A five-minute download link',
    description:
      'Authorisation first, URL second: the caller must be able to see the request (or, for a pending upload, be its uploader), and only then is a signed link produced. The link expires in **five minutes**, is signed over the key and the expiry, and can be opened by an `<img>` with no session cookie. An unguessable key is not an authorisation system — this route is (floor plan §20.14, edgeCases Q71).',
    security: [{ sessionCookie: [] }],
    request: { params: AttachmentParams },
    responses: {
      200: {
        description: 'A short-lived URL.',
        content: { 'application/json': { schema: AttachmentUrlResponse } },
      },
      400: ValidationError,
      401: NoSession,
      404: NotFound,
    },
  });

  const components = [
    ['PresignUploadRequest', PresignUploadRequest],
    ['PresignUploadResponse', PresignUploadResponse],
    ['AttachUploadRequest', AttachUploadRequest],
    ['AttachmentSummary', AttachmentSummary],
    ['AttachmentUrlResponse', AttachmentUrlResponse],
    ['AttachmentParams', AttachmentParams],
  ] as const;

  for (const [name, schema] of components) {
    registry.register(name, schema);
  }
}
