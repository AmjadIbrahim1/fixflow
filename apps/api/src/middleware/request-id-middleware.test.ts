import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';


import { REQUEST_ID_HEADER } from '../lib/request-id.js';

import requestId from './request-id-middleware.js';

function buildApp() {
  const app = express();
  app.use(requestId());
  app.get('/echo', (req, res) => {
    res.json({ requestId: req.requestId });
  });
  return app;
}

describe('requestId middleware', () => {
  it('generates an id when the client sends none', async () => {
    const response = await request(buildApp()).get('/echo');

    expect(response.headers[REQUEST_ID_HEADER]).toBeDefined();
    expect(response.body.requestId).toBe(response.headers[REQUEST_ID_HEADER]);
  });

  it('echoes a valid client-supplied id on the response and the request', async () => {
    const response = await request(buildApp())
      .get('/echo')
      .set(REQUEST_ID_HEADER, 'client-provided-id-1');

    expect(response.headers[REQUEST_ID_HEADER]).toBe('client-provided-id-1');
    expect(response.body.requestId).toBe('client-provided-id-1');
  });

  it('replaces a malformed client id instead of echoing it', async () => {
    const response = await request(buildApp())
      .get('/echo')
      .set(REQUEST_ID_HEADER, 'bad id with spaces');

    expect(response.headers[REQUEST_ID_HEADER]).not.toBe('bad id with spaces');
    expect(response.body.requestId).toBe(response.headers[REQUEST_ID_HEADER]);
  });
});
