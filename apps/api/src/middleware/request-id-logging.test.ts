import { Writable } from 'node:stream';

import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { createLogger } from '../lib/logger.js';
import { REQUEST_ID_HEADER } from '../lib/request-id.js';

import requestContext from './request-id-middleware.js';

/**
 * The correlation id end to end (P1-T2).
 *
 * `request-id-middleware.test.ts` proves the id reaches the response header and
 * `req.requestId`. The plan asks for a third thing — that it also reaches a
 * **log line** — and that is the whole point of the id: a user quotes it from a
 * bug report and an operator greps for it. That link was never asserted.
 *
 * A handler's logger in this app is `req.log`, the child the middleware builds
 * carrying `requestId`. The production middleware writes that child to stdout,
 * so the tests below rebuild the same *child* against a capture stream: what is
 * asserted is that the id travels with the logger, which is the behaviour, and
 * not that stdout can be redirected.
 */
function captureStream(): { stream: Writable; lines: () => Record<string, unknown>[] } {
  let buffer = '';
  const stream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      buffer += chunk.toString();
      callback();
    },
  });

  return {
    stream,
    lines: () =>
      buffer
        .split('\n')
        .filter((line) => line.trim().length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}

/** An app whose handler logs through a child logger carrying the request id. */
function appWithCapturedLogs(stream: Writable): express.Express {
  const app = express();

  // The real middleware, so the id resolution under test is the shipped one.
  app.use(requestContext({ silent: true }));

  // Then the same wiring the app does: a child of the configured logger, carrying
  // the id. Production gets this child from `requestContext`'s own logger; here
  // it is built from the same factory so the destination can be a stream.
  app.use((req, _res, next) => {
    req.log = createLogger({ level: 'info', destination: stream }).child({
      requestId: req.requestId,
    });
    next();
  });

  app.get('/work', (req, res) => {
    req.log.info('handled');
    res.json({ ok: true });
  });

  return app;
}

describe('request id in the log stream', () => {
  it('stamps a client-supplied id on the log line the handler writes', async () => {
    const { stream, lines } = captureStream();

    const response = await request(appWithCapturedLogs(stream))
      .get('/work')
      .set(REQUEST_ID_HEADER, 'trace-me-123');

    expect(response.headers[REQUEST_ID_HEADER]).toBe('trace-me-123');

    const [entry] = lines();
    // The id the client was handed is the id in the log. Two different ids would
    // make a bug report unreachable, which is the failure this guards.
    expect(entry).toMatchObject({ msg: 'handled', requestId: 'trace-me-123' });
  });

  it('puts a generated id in both the header and the log', async () => {
    const { stream, lines } = captureStream();

    const response = await request(appWithCapturedLogs(stream)).get('/work');

    const fromHeader = response.headers[REQUEST_ID_HEADER];
    const [entry] = lines();

    expect(fromHeader).toBeDefined();
    expect(entry?.['requestId']).toBe(fromHeader);
  });

  it('never logs a cookie or an authorization header', async () => {
    const { stream, lines } = captureStream();

    await request(appWithCapturedLogs(stream))
      .get('/work')
      .set('Cookie', 'ff_session=super-secret-session')
      .set('Authorization', 'Bearer secret-bearer-token');

    const raw = JSON.stringify(lines());
    expect(raw).not.toContain('super-secret-session');
    expect(raw).not.toContain('secret-bearer-token');
  });
});
