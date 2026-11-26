import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { createApp } from '../app.js';

const testEnv = { nodeEnv: 'test' as const, corsOrigins: [], silentLogs: true };

describe('OpenAPI document', () => {
  it('serves a 3.1 document at the api prefix', async () => {
    const app = createApp({ env: testEnv });

    const response = await request(app).get('/api/v1/openapi.json');

    expect(response.status).toBe(200);
    expect(response.body.openapi).toMatch(/^3\.1/);
  });

  it('declares the API title and version', async () => {
    const app = createApp({ env: testEnv });

    const response = await request(app).get('/api/v1/openapi.json');

    expect(response.body.info.title).toBe('FixFlow API');
    expect(response.body.info.version).toBe('1.0.0');
  });

  it('documents the health probes', async () => {
    const app = createApp({ env: testEnv });

    const response = await request(app).get('/api/v1/openapi.json');

    expect(response.body.paths).toHaveProperty('/health/live');
    expect(response.body.paths).toHaveProperty('/health/ready');
  });

  it('documents the echo route with its request and response shapes', async () => {
    const app = createApp({ env: testEnv });

    const response = await request(app).get('/api/v1/openapi.json');
    const echo = response.body.paths['/api/v1/echo'];

    expect(echo).toBeDefined();
    expect(echo.post.responses['200']).toBeDefined();
  });

  it('declares the bearer-free session cookie security scheme', async () => {
    const app = createApp({ env: testEnv });

    const response = await request(app).get('/api/v1/openapi.json');

    expect(response.body.components.securitySchemes.sessionCookie).toMatchObject({
      type: 'apiKey',
      in: 'cookie',
      name: 'ff_session',
    });
  });

  it('serves the Swagger UI page', async () => {
    const app = createApp({ env: testEnv });

    const response = await request(app).get('/api/v1/docs/');

    expect(response.status).toBe(200);
    expect(response.text).toContain('swagger');
  });

  it('serves the document to the Swagger UI without auth', async () => {
    const app = createApp({ env: testEnv });

    const document = await request(app).get('/api/v1/openapi.json');
    const docs = await request(app).get('/api/v1/docs/');

    expect(document.status).toBe(200);
    expect(docs.status).toBe(200);
  });
});
