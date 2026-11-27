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
    '/api/v1/auth/login',
    '/api/v1/auth/logout',
    '/api/v1/auth/me',
    '/api/v1/auth/forgot-password',
    '/api/v1/auth/reset-password',
    '/api/v1/auth/change-email',
    '/api/v1/auth/change-email/confirm',
    '/api/v1/auth/session/tenant',
  ];

  const organizationPaths = [
    '/api/v1/organizations/search',
    '/api/v1/organizations',
    '/api/v1/memberships/me',
    '/api/v1/memberships/join',
    '/api/v1/organizations/{organizationId}/members',
    '/api/v1/organizations/{organizationId}/members/{membershipId}/approve',
    '/api/v1/organizations/{organizationId}/members/{membershipId}/reject',
    '/api/v1/organizations/{organizationId}/members/{membershipId}',
  ];

  it('documents every auth route under the Auth tag', () => {
    for (const path of authPaths) {
      // `GET /me` is the only read; everything else mutates.
      const operation = document.paths?.[path]?.post ?? document.paths?.[path]?.get;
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
      'LoginRequest',
      'LoginResponse',
      'MeResponse',
      'ForgotPasswordRequest',
      'ResetPasswordRequest',
      'ResetPasswordResponse',
      'ChangeEmailRequest',
      'ChangeEmailConfirmRequest',
      'ChangeEmailConfirmResponse',
    ]) {
      expect(schemas, `${name} is missing from components`).toHaveProperty([name]);
    }
  });

  it('describes the register body with the fields the contract requires', () => {
    const register = document.components?.schemas?.['RegisterRequest'] as
      { properties?: Record<string, unknown>; required?: string[] } | undefined;

    expect(Object.keys(register?.properties ?? {}).sort()).toEqual([
      'email',
      'locale',
      'name',
      'password',
    ]);
    expect(register?.required).toEqual(['name', 'email', 'password']);
  });

  it('documents every organization and membership route', () => {
    for (const path of organizationPaths) {
      const item = document.paths?.[path];
      const operation = item?.get ?? item?.post ?? item?.delete;
      expect(operation, `${path} is missing from the document`).toBeDefined();
      expect(operation?.tags?.some((tag) => tag === 'Organizations' || tag === 'Memberships')).toBe(
        true,
      );
    }
  });

  it('exposes the organization and membership models as components', () => {
    const schemas = document.components?.schemas ?? {};

    for (const name of [
      'OrganizationSummary',
      'OrganizationSearchResponse',
      'CreateOrganizationRequest',
      'CreateOrganizationResponse',
      'MyMembership',
      'MyMembershipResponse',
      'MemberSummary',
      'MemberListResponse',
      'JoinRequest',
      'ApproveMemberRequest',
      'MembershipActionResponse',
      'SwitchTenantRequest',
      'SwitchTenantResponse',
    ]) {
      expect(schemas, `${name} is missing from components`).toHaveProperty([name]);
    }
  });

  it('declares the session cookie scheme the client will rely on', () => {
    const scheme = document.components?.securitySchemes?.['sessionCookie'] as
      { type?: string; in?: string; name?: string } | undefined;

    expect(scheme).toMatchObject({ type: 'apiKey', in: 'cookie', name: 'ff_session' });
  });

  it('declares the API identity', () => {
    expect(document.info.title).toBe('FixFlow API');
    expect(document.info.version).toBe('1.0.0');
  });

  it('documents the health probes and the echo route', () => {
    expect(document.paths).toHaveProperty(['/health/live']);
    expect(document.paths).toHaveProperty(['/health/ready']);

    const echo = document.paths?.['/api/v1/echo'];
    expect(echo?.post?.responses).toHaveProperty(['200']);
  });
});
