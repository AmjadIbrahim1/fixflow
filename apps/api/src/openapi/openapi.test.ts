import { describe, expect, it } from 'vitest';

import { generateOpenApiDocument } from './document.js';

/**
 * The served document must describe the auth module.
 *
 * These assertions are about *generation*, not about route behaviour: they fail
 * if a contract schema cannot be converted, if a path is registered without a
 * tag, or if the registration call in `registry.ts` is ever dropped. Without
 * them, `registry.registerPath` could silently do nothing and every other test
 * would still pass.
 */
describe('OpenAPI document', () => {
  const document = generateOpenApiDocument('https://api.fixflow.test');

  const authPaths = [
    '/api/v1/auth/register',
    '/api/v1/auth/verify-email',
    '/api/v1/auth/resend-verification',
  ];

  it('documents every auth route under the Auth tag', () => {
    for (const path of authPaths) {
      const operation = document.paths?.[path]?.post;
      expect(operation, `${path} is missing from the document`).toBeDefined();
      expect(operation?.tags).toContain('Auth');
    }
  });

  it('exposes the auth request and response models as components', () => {
    const schemas = document.components?.schemas ?? {};

    for (const name of [
      'RegisterRequest',
      'RegisterResponse',
      'VerifyEmailRequest',
      'VerifyEmailResponse',
      'ResendVerificationRequest',
      'AcceptedResponse',
    ]) {
      expect(schemas, `${name} is missing from components`).toHaveProperty([name]);
    }
  });

  it('describes the register body with the fields the contract requires', () => {
    const register = document.components?.schemas?.['RegisterRequest'] as
      | { properties?: Record<string, unknown>; required?: string[] }
      | undefined;

    expect(Object.keys(register?.properties ?? {}).sort()).toEqual([
      'email',
      'locale',
      'name',
      'password',
    ]);
    expect(register?.required).toEqual(['name', 'email', 'password']);
  });

  it('keeps the session cookie scheme the client will rely on', () => {
    const scheme = document.components?.securitySchemes?.['sessionCookie'] as
      | { type?: string; in?: string; name?: string }
      | undefined;

    expect(scheme).toMatchObject({ type: 'apiKey', in: 'cookie', name: 'ff_session' });
  });
});
