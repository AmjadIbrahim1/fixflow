import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';

import { createTestApp } from '../../test/helpers/app.js';

import { errorHandler } from './error-handler.js';
import { rejectTenantInBody } from './tenant-in-body.js';

import type { Express } from 'express';

/**
 * Tenant identity is never accepted from the client (Global Constraint 4).
 *
 * The rule has two halves. The first is that the server resolves the tenant from
 * the authenticated membership and ignores anything else — that is enforced by
 * the guards. The second is this one: a request that *tries* to name a tenant is
 * refused loudly, because a client that sends `tenantId` believes it is choosing
 * the tenant, and a silent ignore teaches the wrong lesson to whoever writes the
 * next client.
 *
 * `400 TENANT_IN_BODY` rather than `403`: the request is malformed for this API,
 * not forbidden — the caller may be perfectly entitled to act, just not to say
 * which tenant that is.
 */
function buildApp(): Express {
  const app = express();
  app.use(express.json());
  app.use(rejectTenantInBody);
  app.post('/thing', (_req, res) => {
    res.status(200).json({ ok: true });
  });
  app.get('/thing', (_req, res) => {
    res.status(200).json({ ok: true });
  });
  // The product's own handler, so the assertions below see the envelope a client
  // actually receives rather than Express's default HTML error page.
  app.use(errorHandler({ nodeEnv: 'test' }));
  return app;
}

describe('rejectTenantInBody', () => {
  let app: Express;

  beforeEach(() => {
    app = buildApp();
  });

  it('accepts a body that names no tenant', async () => {
    const response = await request(app).post('/thing').send({ name: 'Nile Tower' });
    expect(response.status).toBe(200);
  });

  it.each(['tenantId', 'tenant_id', 'TenantId', 'TENANT_ID'])(
    'rejects a body carrying `%s`',
    async (key) => {
      const response = await request(app)
        .post('/thing')
        .send({ name: 'Nile Tower', [key]: '01a21d2a-1d58-723f-9edc-5dba74a3905e' });

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe('TENANT_IN_BODY');
      expect(response.body.error.details[0].path).toBe(key);
    },
  );

  it('rejects a nested tenant key', async () => {
    // A client that nests it is not less wrong, and a toast about the wrong field
    // is worse than none: the path names exactly where the key was.
    const response = await request(app)
      .post('/thing')
      .send({ property: { name: 'Tower', tenantId: 'x' } });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('TENANT_IN_BODY');
    expect(response.body.error.details[0].path).toBe('property.tenantId');
  });

  it('rejects a tenant key in the query string', async () => {
    const response = await request(app).get('/thing?tenant_id=abc');
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('TENANT_IN_BODY');
    expect(response.body.error.details[0].path).toBe('tenant_id');
  });

  it('rejects a tenant key inside an array of objects', async () => {
    const response = await request(app)
      .post('/thing')
      .send({ items: [{ tenantId: 'x' }] });

    expect(response.status).toBe(400);
    expect(response.body.error.details[0].path).toBe('items.0.tenantId');
  });

  it('is mounted on the versioned API router, not left to each module', async () => {
    // The unit tests above prove the rule; this proves the wiring, which is the
    // half that silently goes missing when a module forgets to opt in.
    const app = createTestApp();
    const response = await request(app).post('/api/v1/echo').send({ tenantId: 'x' });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('TENANT_IN_BODY');
  });
});
