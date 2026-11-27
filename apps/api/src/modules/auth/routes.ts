import {
  registerRequestSchema,
  resendVerificationRequestSchema,
  verifyEmailRequestSchema,
} from '@fixflow/contracts';
import { Router } from 'express';


import { asyncHandler } from '../../lib/async-handler.js';
import { parseBody } from '../../lib/validate.js';

import type { AuthService } from './service.js';

/**
 * HTTP surface for registration and verification.
 *
 * The router is deliberately thin: it parses, delegates, and chooses a status
 * code. Every rule — strength, uniqueness, token lifetime, throttling — lives in
 * `AuthService`, so it is enforceable from a job or a test without going through
 * Express.
 *
 * Status codes carry meaning the client relies on:
 *   201 created · 200 verified · 202 accepted (deliberately opaque)
 */
export function createAuthRouter(auth: AuthService): Router {
  const router = Router();

  router.post(
    '/register',
    asyncHandler(async (req, res) => {
      const input = parseBody(registerRequestSchema, req.body);
      const result = await auth.register(input);
      res.status(201).json(result);
    }),
  );

  router.post(
    '/verify-email',
    asyncHandler(async (req, res) => {
      const input = parseBody(verifyEmailRequestSchema, req.body);
      const result = await auth.verifyEmail(input);
      res.status(200).json(result);
    }),
  );

  router.post(
    '/resend-verification',
    asyncHandler(async (req, res) => {
      const input = parseBody(resendVerificationRequestSchema, req.body);
      await auth.resendVerification(input);
      // 202 with a fixed body: whether the address exists, is already verified,
      // or was throttled is not the caller's business.
      res.status(202).json({ accepted: true });
    }),
  );

  return router;
}
