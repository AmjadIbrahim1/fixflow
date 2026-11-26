import compression from 'compression';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';

import { REQUEST_ID_HEADER } from '../lib/request-id.js';

export interface SecurityMiddlewareOptions {
  /** Origins allowed to send credentialed cross-origin requests. */
  corsOrigins: string[];
  /** Enable HSTS. Only meaningful over HTTPS, so off in local development. */
  enableHsts: boolean;
  /** Max accepted JSON body size, e.g. `1mb`. */
  bodyLimit?: string;
}

/**
 * Applies the security and parsing middleware stack.
 *
 * Order is deliberate:
 * 1. helmet — response headers before anything can write a body.
 * 2. cors — must run early so preflights short-circuit before auth work.
 * 3. compression — wraps subsequent writers.
 * 4. cookie/body parsers — populate the request for handlers.
 *
 * CORS uses an explicit allowlist, never a wildcard: the session cookie is
 * `SameSite=Lax` and credentials are enabled, and `*` is illegal with
 * credentials. A disallowed origin simply receives no CORS header, so the
 * browser blocks the read; the request itself is still rejected downstream by
 * the origin check on state-changing calls.
 */
export function applySecurityMiddleware(
  app: Express,
  options: SecurityMiddlewareOptions,
): void {
  const { corsOrigins, enableHsts, bodyLimit = '1mb' } = options;

  app.use(
    helmet({
      // HSTS over plain HTTP locally would pin the browser to https for
      // localhost, which is painful to undo. Enabled only where TLS is real.
      hsts: enableHsts ? { maxAge: 31_536_000, includeSubDomains: true } : false,
      crossOriginResourcePolicy: { policy: 'same-site' },
    }),
  );

  app.use(
    cors({
      origin(origin, callback) {
        // No Origin header: same-origin request, curl, or a server-to-server
        // call. Not a CORS request, so nothing to allow or deny here.
        if (!origin) {
          callback(null, false);
          return;
        }
        callback(null, corsOrigins.includes(origin));
      },
      credentials: true,
      methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', REQUEST_ID_HEADER],
      exposedHeaders: [REQUEST_ID_HEADER],
      maxAge: 600,
    }),
  );

  app.use(compression());
  app.use(cookieParser());
  app.use(express.json({ limit: bodyLimit }));
  app.use(express.urlencoded({ extended: false, limit: bodyLimit }));
}
