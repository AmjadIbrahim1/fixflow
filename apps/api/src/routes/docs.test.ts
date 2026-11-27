import { describe, expect, it } from 'vitest';

import { createTestApp, request } from '../../test/helpers/app.js';

/**
 * How the document is *served*, not what it contains.
 *
 * Contents are asserted in `openapi/openapi.test.ts` against the generated
 * document directly. Splitting the two keeps this file about transport (status,
 * content type, reachability without a session) and that one about the document
 * itself, so a failure points at one or the other instead of both.
 */
describe('OpenAPI endpoint', () => {
  it('serves a JSON document at the api prefix', async () => {
    const response = await request(createTestApp()).get('/api/v1/openapi.json');

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toMatch(/application\/json/);
    expect(response.body.openapi).toMatch(/^3\.1/);
  });

  it('serves the document and the Swagger UI page without a session', async () => {
    const app = createTestApp();

    // Docs are not behind authentication: they are read by developers and by the
    // web client's code generation, and hiding them only hides them from the
    // people who need them.
    const document = await request(app).get('/api/v1/openapi.json');
    const docs = await request(app).get('/api/v1/docs/');

    expect(document.status).toBe(200);
    expect(docs.status).toBe(200);
    expect(docs.text).toContain('swagger');
  });

  it('does not serve the document when docs are disabled', async () => {
    const response = await request(createTestApp({ enableDocs: false })).get(
      '/api/v1/openapi.json',
    );

    // Production turns docs off by default; a 404 must not leak which paths exist.
    expect(response.status).toBe(404);
  });
});
