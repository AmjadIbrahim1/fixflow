import { AppError } from '@fixflow/shared';
import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { errorHandler, type FailureContext } from './error-handler.js';
import { notFoundHandler } from './not-found.js';
import requestContext from './request-id-middleware.js';

/**
 * Builds a throwaway app so each case controls exactly which error reaches the
 * handler. `NODE_ENV` is passed explicitly: the leak-prevention branch depends
 * on it, and the ambient value must not decide what the test proves.
 */
function buildApp(
  nodeEnv: 'development' | 'production' = 'development',
  reportError?: (error: unknown, context: FailureContext) => void,
) {
  const app = express();
  // Silent logger: these tests assert on HTTP behaviour, and a real log sink
  // would bury failures in noise.
  app.use(requestContext({ silent: true }));
  // Express 5 leaves `req.body` undefined without a parser, which would turn
  // every schema failure into a root-level "Required" instead of per-field.
  app.use(express.json());

  app.get('/app-error', () => {
    throw AppError.fromCode('FORBIDDEN', 'You cannot do that');
  });

  app.get('/app-error-details', () => {
    throw new AppError('VALIDATION_ERROR', 400, 'Invalid input', [
      { path: 'email', message: 'Required' },
    ]);
  });

  app.post('/zod-body', (req, _res, next) => {
    const schema = z.object({ email: z.string().email(), age: z.number().int().min(18) }).strict();
    const result = schema.safeParse(req.body);
    if (!result.success) {
      next(result.error);
      return;
    }
    _res.json({ ok: true });
  });

  app.get('/boom', () => {
    throw new Error('database password is hunter2');
  });

  app.get('/string-throw', () => {
    // Express 5 forwards non-Error throws; the handler must normalise them.
    throw 'not an error object';
  });

  app.get('/deadlock', () => {
    // Drizzle wraps the driver error, so the code is on the cause chain.
    const driver = Object.assign(new Error('deadlock detected'), { code: '40P01' });
    throw Object.assign(new Error('query failed'), { cause: driver });
  });

  app.get('/serialization', () => {
    const driver = Object.assign(new Error('could not serialize access'), { code: '40001' });
    throw Object.assign(new Error('query failed'), { cause: driver });
  });

  app.use(notFoundHandler);
  app.use(errorHandler({ nodeEnv, ...(reportError === undefined ? {} : { reportError }) }));
  return app;
}

describe('errorHandler', () => {
  it('maps an AppError to its status and code', async () => {
    const response = await request(buildApp()).get('/app-error');

    expect(response.status).toBe(403);
    expect(response.body).toEqual({
      error: { code: 'FORBIDDEN', message: 'You cannot do that', requestId: expect.any(String) },
    });
  });

  it('preserves details on the envelope', async () => {
    const response = await request(buildApp()).get('/app-error-details');

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
    expect(response.body.error.details).toEqual([{ path: 'email', message: 'Required' }]);
  });

  it('turns a ZodError into VALIDATION_ERROR with per-field details', async () => {
    const response = await request(buildApp())
      .post('/zod-body')
      .send({ email: 'not-an-email', age: 10 });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
    expect(response.body.error.details).toEqual(
      expect.arrayContaining([
        { path: 'email', message: expect.any(String) },
        { path: 'age', message: expect.any(String) },
      ]),
    );
  });

  it('rejects unknown keys on a strict schema', async () => {
    const response = await request(buildApp())
      .post('/zod-body')
      .send({ email: 'a@b.co', age: 20, tenant_id: 'other-tenant' });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('includes the request id from the middleware', async () => {
    const response = await request(buildApp()).get('/app-error').set('x-request-id', 'trace-me');

    expect(response.body.error.requestId).toBe('trace-me');
  });

  it('hides an unexpected error message in production', async () => {
    const response = await request(buildApp('production')).get('/boom');

    expect(response.status).toBe(500);
    expect(response.body.error.code).toBe('INTERNAL_ERROR');
    expect(JSON.stringify(response.body)).not.toContain('hunter2');
    expect(response.body.error.message).not.toContain('database password');
  });

  it('surfaces an unexpected error message in development', async () => {
    const response = await request(buildApp('development')).get('/boom');

    expect(response.status).toBe(500);
    expect(response.body.error.message).toContain('database password');
  });

  it('never leaks a stack trace to the client', async () => {
    const response = await request(buildApp('development')).get('/boom');

    expect(JSON.stringify(response.body)).not.toContain(' at ');
    expect(response.body.error).not.toHaveProperty('stack');
  });

  it('normalises a thrown non-Error value', async () => {
    const response = await request(buildApp()).get('/string-throw');

    expect(response.status).toBe(500);
    expect(response.body.error.code).toBe('INTERNAL_ERROR');
  });

  it('maps a deadlock or serialization abort to a retryable 409, not a 500', async () => {
    for (const path of ['/deadlock', '/serialization']) {
      const response = await request(buildApp()).get(path);

      expect(response.status, path).toBe(409);
      expect(response.body.error.code, path).toBe('CONFLICT');
      expect(response.body.error.message, path).toMatch(/retry/i);
      expect(response.headers['retry-after'], path).toBe('1');
    }
  });

  it('keeps a transport 4xx status instead of reporting a server fault', async () => {
    const app = express();
    app.use(requestContext({ silent: true }));
    app.post('/too-large', (_req, _res, next) => {
      // Shaped like the error body-parser raises for an oversized payload.
      const error = Object.assign(new Error('request entity too large'), {
        status: 413,
        statusCode: 413,
        type: 'entity.too.large',
      });
      next(error);
    });
    app.use(errorHandler({ nodeEnv: 'test' }));

    const response = await request(app).post('/too-large').send({});

    expect(response.status).toBe(413);
    expect(response.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('keeps a malformed-JSON 400 instead of reporting a server fault', async () => {
    const app = express();
    app.use(requestContext({ silent: true }));
    app.use(express.json());
    app.post('/json', (_req, res) => res.json({ ok: true }));
    app.use(errorHandler({ nodeEnv: 'test' }));

    const response = await request(app)
      .post('/json')
      .set('Content-Type', 'application/json')
      .send('{"broken": ');

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
  });
});

describe('notFoundHandler', () => {
  it('produces the error envelope with the method and path', async () => {
    const response = await request(buildApp()).delete('/no/such/thing');

    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('NOT_FOUND');
    expect(response.body.error.message).toContain('DELETE');
    expect(response.body.error.message).toContain('/no/such/thing');
  });
});

/**
 * The telemetry seam (P13-T5). What matters is not that a reporter is called but
 * *when*: only the failures a user did not cause deserve an alert, and each one
 * has to carry the request id the client was given.
 */
describe('errorHandler telemetry', () => {
  it('reports an unexpected error with the request id it answered with', async () => {
    const reportError = vi.fn();
    const response = await request(buildApp('production', reportError))
      .get('/boom')
      .set('x-request-id', 'trace-abc');

    expect(response.status).toBe(500);
    expect(reportError).toHaveBeenCalledTimes(1);

    const [error, context] = reportError.mock.calls[0] as [unknown, FailureContext];
    expect((error as Error).message).toContain('database password');
    expect(context).toEqual({
      requestId: 'trace-abc',
      method: 'GET',
      route: '/boom',
      status: 500,
    });
  });

  it('reports a deliberate 5xx application error', async () => {
    const reportError = vi.fn();
    const app = express();
    app.use(requestContext({ silent: true }));
    app.get('/down', () => {
      throw new AppError('INTERNAL_ERROR', 503, 'Service unavailable');
    });
    app.use(errorHandler({ nodeEnv: 'production', reportError }));

    const response = await request(app).get('/down');

    expect(response.status).toBe(503);
    expect(reportError.mock.calls[0]?.[1]).toMatchObject({ status: 503, route: '/down' });
  });

  it('says nothing about a client mistake', async () => {
    const reportError = vi.fn();
    const app = buildApp('production', reportError);

    await request(app).get('/app-error');
    await request(app).post('/zod-body').send({ email: 'bad', age: 3 });
    await request(app).get('/deadlock');
    await request(app).delete('/no/such/thing');

    // Four rejections, zero pages: a 403, a validation error, an abandoned
    // transaction, and a 404 are all the caller's business.
    expect(reportError).not.toHaveBeenCalled();
  });

  it('does not report when telemetry is disabled', async () => {
    const response = await request(buildApp('production')).get('/boom');

    // No seam means no reporter; the response must be identical either way.
    expect(response.status).toBe(500);
    expect(response.body.error.code).toBe('INTERNAL_ERROR');
  });
});
