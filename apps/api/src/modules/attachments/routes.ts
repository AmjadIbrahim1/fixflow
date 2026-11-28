import { attachUploadRequestSchema, presignUploadRequestSchema } from '@fixflow/contracts';
import express, { Router } from 'express';
import { z } from 'zod';

import { asyncHandler } from '../../lib/async-handler.js';
import { parseBody, parseParam, parseQuery } from '../../lib/validate.js';
import { getTenantScope } from '../../middleware/auth-context.js';
import { requirePermission } from '../../middleware/require-permission.js';
import { requireTenant } from '../../middleware/require-tenant.js';

import type { SessionCookie } from '../auth/session-cookie.js';
import type { MembershipService } from '../memberships/service.js';
import type { AttachmentService } from './service.js';

const uuidParam = z.string().uuid();

export interface AttachmentsRouterOptions {
  cookie: SessionCookie;
  members: MembershipService;
}

/**
 * Attachment upload and linking (P5-T4).
 *
 * Bytes are accepted by *this* API rather than straight into storage, because the
 * one check that matters — what the file actually is — has to happen before the
 * file is kept. The cost is bytes through the API process; the benefit is that a
 * PDF renamed to `.png` never becomes a stored object.
 */
export function createAttachmentsRouter(
  service: AttachmentService,
  options: AttachmentsRouterOptions,
): Router {
  const router = Router({ mergeParams: true });
  const tenantGuard = requireTenant(options.members, {
    cookie: options.cookie,
    param: 'organizationId',
  });

  router.post(
    '/uploads/presign',
    tenantGuard,
    requirePermission('request.create'),
    asyncHandler(async (req, res) => {
      const input = parseBody(presignUploadRequestSchema, req.body);
      res.status(201).json(await service.presign(getTenantScope(req), input));
    }),
  );

  /**
   * Receives the bytes.
   *
   * `express.raw` with the 6 MB limit (5 MB of image plus overhead) is mounted only
   * on this route: the JSON body parser would reject an image, and a global raw
   * parser would change what every other route accepts.
   */
  router.put(
    '/uploads/:uploadId/content',
    tenantGuard,
    express.raw({ type: () => true, limit: '6mb' }),
    asyncHandler(async (req, res) => {
      const uploadId = parseParam(uuidParam, req.params['uploadId']);
      const body: unknown = req.body;
      if (!Buffer.isBuffer(body)) {
        res.status(400).json({
          error: {
            code: 'VALIDATION_ERROR',
            message: 'أرسل بيانات الصورة في جسم الطلب.',
            details: [{ path: 'content', message: 'binary body required' }],
          },
        });
        return;
      }

      res.status(200).json(await service.storeUpload(getTenantScope(req), uploadId, body));
    }),
  );

  router.get(
    '/maintenance-requests/:requestId/attachments',
    tenantGuard,
    asyncHandler(async (req, res) => {
      const requestId = parseParam(uuidParam, req.params['requestId']);
      res.status(200).json({ data: await service.listForRequest(getTenantScope(req), requestId) });
    }),
  );

  router.post(
    '/maintenance-requests/:requestId/attachments',
    tenantGuard,
    requirePermission('request.create'),
    asyncHandler(async (req, res) => {
      const requestId = parseParam(uuidParam, req.params['requestId']);
      const input = parseBody(attachUploadRequestSchema, req.body);
      res.status(201).json(await service.attach(getTenantScope(req), requestId, input.uploadId));
    }),
  );

  router.get(
    '/attachments/:attachmentId/url',
    tenantGuard,
    asyncHandler(async (req, res) => {
      const attachmentId = parseParam(uuidParam, req.params['attachmentId']);
      res.status(200).json(await service.url(getTenantScope(req), attachmentId));
    }),
  );

  return router;
}

/**
 * Redeems a signed download link.
 *
 * Mounted at the API root, not under an organization: a presigned URL is opened by
 * an `<img>` tag, which carries no session cookie. The signature *is* the
 * authority for this one route, and it is checked against the key and expiry — so
 * a client cannot extend the window by editing the query string.
 */
export function createSignedDownloadRouter(service: AttachmentService): Router {
  const router = Router();

  router.get(
    '/uploads/raw/:key',
    asyncHandler(async (req, res) => {
      const key = parseParam(z.string().min(1).max(300), req.params['key']);
      const { expires, signature } = parseQuery(
        z.object({ expires: z.coerce.number().int(), signature: z.string().min(1) }),
        req.query,
      );

      const bytes = await service.resolveSigned(key, expires, signature);
      if (bytes === null) {
        res.status(403).json({
          error: { code: 'FORBIDDEN', message: 'الرابط منتهي أو غير صالح.' },
        });
        return;
      }

      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Cache-Control', 'private, max-age=60');
      res.status(200).end(Buffer.from(bytes));
    }),
  );

  return router;
}
