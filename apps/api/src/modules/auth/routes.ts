import {
  changeEmailConfirmRequestSchema,
  changeEmailRequestSchema,
  forgotPasswordRequestSchema,
  loginRequestSchema,
  registerRequestSchema,
  resendVerificationRequestSchema,
  resetPasswordRequestSchema,
  switchTenantRequestSchema,
  verifyEmailRequestSchema,
} from '@fixflow/contracts';
import { Router } from 'express';

import { asyncHandler } from '../../lib/async-handler.js';
import { limiterAddress } from '../../lib/limiter-address.js';
import { parseBody } from '../../lib/validate.js';

import type { LoginContext, AuthService, PasswordResetContext } from './service.js';
import type { SessionCookie } from './session-cookie.js';

export interface AuthRouterOptions {
  /** Writes and clears the session cookie. The service never touches HTTP. */
  cookie: SessionCookie;
}

/**
 * HTTP surface for registration, verification, login, logout, and identity.
 *
 * The router is deliberately thin: it parses, delegates, and chooses a status
 * code. Every rule — strength, uniqueness, token lifetime, throttling, timing
 * equalisation — lives in `AuthService`, so it is enforceable from a job or a
 * test without going through Express.
 *
 * Status codes carry meaning the client relies on:
 *   201 created · 200 ok · 202 accepted (deliberately opaque) · 204 no content
 */
export function createAuthRouter(auth: AuthService, options: AuthRouterOptions): Router {
  const router = Router();

  router.post(
    '/register',
    asyncHandler(async (req, res) => {
      const input = parseBody(registerRequestSchema, req.body);
      // The socket peer, not `req.ip`: see `lib/limiter-address.ts`.
      const result = await auth.register(input, { ip: limiterAddress(req) });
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

  router.post(
    '/login',
    asyncHandler(async (req, res) => {
      const input = parseBody(loginRequestSchema, req.body);

      const context: LoginContext = { ip: limiterAddress(req) };
      const userAgent = req.get('user-agent');
      if (userAgent !== undefined) context.userAgent = userAgent;

      const result = await auth.login(input, context);

      // Cookie before body: if serialising the body ever throws, the caller must
      // not be left holding a session the browser was never told about.
      options.cookie.set(res, result.sessionId);
      res.status(200).json({ userId: result.userId, activeTenantId: result.activeTenantId });
    }),
  );

  router.post(
    '/logout',
    asyncHandler(async (req, res) => {
      // Reading the cookie is enough; a missing or forged one destroys nothing.
      await auth.logout(options.cookie.read(req));
      // Cleared even when no session was found, so a stale cookie cannot linger
      // in the browser and be replayed against a later session.
      options.cookie.clear(res);
      res.status(204).end();
    }),
  );

  router.get(
    '/me',
    asyncHandler(async (req, res) => {
      const { me, session, renewed } = await auth.getMe(options.cookie.read(req));

      // Sliding expiry: the server only extended the session when it was due, so
      // the browser is told to match. Re-issuing the cookie on every call would
      // claim a lifetime the store is not honouring.
      if (renewed) {
        options.cookie.set(res, session.id);
      }

      res.status(200).json(me);
    }),
  );

  router.post(
    '/session/tenant',
    asyncHandler(async (req, res) => {
      const input = parseBody(switchTenantRequestSchema, req.body);
      const sessionId = options.cookie.read(req);
      const result = await auth.switchTenant(sessionId, input);

      // A session opened while the membership was pending carries no tenant; this
      // call is where it catches up, so the cookie is re-issued with the same id.
      if (sessionId !== null) options.cookie.set(res, sessionId);

      res.status(200).json(result);
    }),
  );

  router.post(
    '/forgot-password',
    asyncHandler(async (req, res) => {
      const input = parseBody(forgotPasswordRequestSchema, req.body);

      const context: PasswordResetContext = { ip: limiterAddress(req) };

      await auth.forgotPassword(input, context);
      // 202 with a fixed body: whether the address exists, is deactivated, or was
      // asked for a moment ago is not the caller's business.
      res.status(202).json({ accepted: true });
    }),
  );

  router.post(
    '/reset-password',
    asyncHandler(async (req, res) => {
      const input = parseBody(resetPasswordRequestSchema, req.body);
      const result = await auth.resetPassword(input);

      // Every session was revoked — including the one this browser was using — so
      // the cookie must go with them rather than point at a session that no longer
      // exists.
      options.cookie.clear(res);
      res.status(200).json(result);
    }),
  );

  router.post(
    '/change-email',
    asyncHandler(async (req, res) => {
      const input = parseBody(changeEmailRequestSchema, req.body);
      // The service resolves the caller from the session itself: the tenant and the
      // user are never taken from the body.
      await auth.requestEmailChange(options.cookie.read(req), input);
      res.status(202).json({ accepted: true });
    }),
  );

  router.post(
    '/change-email/confirm',
    asyncHandler(async (req, res) => {
      const input = parseBody(changeEmailConfirmRequestSchema, req.body);
      // Deliberately unauthenticated: the two links arrive in two inboxes, which
      // may well be open on two devices. The token is the credential.
      const result = await auth.confirmEmailChange(input);
      res.status(200).json(result);
    }),
  );

  return router;
}
