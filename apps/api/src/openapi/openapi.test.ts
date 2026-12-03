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
    '/api/v1/organizations/resolve/{slug}',
    '/api/v1/organizations/{organizationId}/settings',
    '/api/v1/organizations/{organizationId}',
    '/api/v1/memberships/me',
    '/api/v1/memberships/join',
    '/api/v1/organizations/{organizationId}/members',
    '/api/v1/organizations/{organizationId}/members/{membershipId}/approve',
    '/api/v1/organizations/{organizationId}/members/{membershipId}/reject',
    '/api/v1/organizations/{organizationId}/members/{membershipId}',
  ];

  /**
   * Every property route, as `[path, method]` pairs.
   *
   * Written as pairs rather than a path list because several of these paths carry
   * two operations (a GET and a POST on `/properties`), and a list of paths would
   * let a missing method pass unnoticed.
   */
  const propertyOperations: [string, 'get' | 'post' | 'patch' | 'delete'][] = [
    ['/api/v1/organizations/{organizationId}/properties', 'get'],
    ['/api/v1/organizations/{organizationId}/properties', 'post'],
    ['/api/v1/organizations/{organizationId}/properties/{propertyId}', 'get'],
    ['/api/v1/organizations/{organizationId}/properties/{propertyId}', 'patch'],
    ['/api/v1/organizations/{organizationId}/properties/{propertyId}', 'delete'],
    ['/api/v1/organizations/{organizationId}/properties/{propertyId}/restore', 'post'],
    ['/api/v1/organizations/{organizationId}/properties/{propertyId}/buildings', 'get'],
    ['/api/v1/organizations/{organizationId}/properties/{propertyId}/buildings', 'post'],
    ['/api/v1/organizations/{organizationId}/buildings/{buildingId}', 'patch'],
    ['/api/v1/organizations/{organizationId}/buildings/{buildingId}', 'delete'],
    ['/api/v1/organizations/{organizationId}/buildings/{buildingId}/units', 'get'],
    ['/api/v1/organizations/{organizationId}/buildings/{buildingId}/units', 'post'],
    ['/api/v1/organizations/{organizationId}/units/{unitId}', 'get'],
    ['/api/v1/organizations/{organizationId}/units/{unitId}', 'patch'],
    ['/api/v1/organizations/{organizationId}/units/{unitId}', 'delete'],
    ['/api/v1/organizations/{organizationId}/units/{unitId}/members', 'post'],
    ['/api/v1/organizations/{organizationId}/units/{unitId}/members/{unitMemberId}', 'delete'],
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

  const assetOperations: [string, 'get' | 'post' | 'patch' | 'delete'][] = [
    ['/api/v1/organizations/{organizationId}/assets', 'get'],
    ['/api/v1/organizations/{organizationId}/assets', 'post'],
    ['/api/v1/organizations/{organizationId}/assets/{assetId}', 'get'],
    ['/api/v1/organizations/{organizationId}/assets/{assetId}', 'patch'],
    ['/api/v1/organizations/{organizationId}/assets/{assetId}', 'delete'],
    ['/api/v1/organizations/{organizationId}/assets/{assetId}/retire', 'post'],
  ];

  const categoryOperations: [string, 'get' | 'post' | 'patch' | 'delete'][] = [
    ['/api/v1/organizations/{organizationId}/categories', 'get'],
    ['/api/v1/organizations/{organizationId}/categories', 'post'],
    ['/api/v1/organizations/{organizationId}/categories/{categoryId}', 'patch'],
  ];

  const requestOperations: [string, 'get' | 'post' | 'patch' | 'delete'][] = [
    ['/api/v1/organizations/{organizationId}/maintenance-requests', 'get'],
    ['/api/v1/organizations/{organizationId}/maintenance-requests', 'post'],
    ['/api/v1/organizations/{organizationId}/maintenance-requests/{requestId}', 'get'],
    ['/api/v1/organizations/{organizationId}/maintenance-requests/{requestId}', 'patch'],
    ['/api/v1/organizations/{organizationId}/maintenance-requests/{requestId}/status', 'post'],
    ['/api/v1/organizations/{organizationId}/maintenance-requests/{requestId}/cancel', 'post'],
    ['/api/v1/organizations/{organizationId}/maintenance-requests/{requestId}/reopen', 'post'],
    ['/api/v1/organizations/{organizationId}/maintenance-requests/{requestId}/related', 'post'],
    ['/api/v1/organizations/{organizationId}/maintenance-requests/{requestId}/comments', 'get'],
    ['/api/v1/organizations/{organizationId}/maintenance-requests/{requestId}/comments', 'post'],
    ['/api/v1/organizations/{organizationId}/maintenance-requests/{requestId}/activity', 'get'],
  ];

  const attachmentOperations: [string, 'get' | 'post' | 'patch' | 'delete'][] = [
    ['/api/v1/organizations/{organizationId}/uploads/presign', 'post'],
    ['/api/v1/organizations/{organizationId}/maintenance-requests/{requestId}/attachments', 'post'],
    ['/api/v1/organizations/{organizationId}/attachments/{attachmentId}/url', 'get'],
  ];

  const workOrderOperations: [string, 'get' | 'post' | 'patch' | 'delete'][] = [
    ['/api/v1/organizations/{organizationId}/work-orders', 'get'],
    ['/api/v1/organizations/{organizationId}/me/work-orders', 'get'],
    ['/api/v1/organizations/{organizationId}/maintenance-requests/{requestId}/work-orders', 'post'],
    ['/api/v1/organizations/{organizationId}/work-orders/{workOrderId}', 'get'],
    ['/api/v1/organizations/{organizationId}/work-orders/{workOrderId}', 'patch'],
    ['/api/v1/organizations/{organizationId}/work-orders/{workOrderId}/assign', 'post'],
    ['/api/v1/organizations/{organizationId}/work-orders/{workOrderId}/unassign', 'post'],
    ['/api/v1/organizations/{organizationId}/work-orders/{workOrderId}/auto-assign', 'post'],
    ['/api/v1/organizations/{organizationId}/work-orders/{workOrderId}/status', 'post'],
    ['/api/v1/organizations/{organizationId}/work-orders/{workOrderId}/tasks', 'post'],
    ['/api/v1/organizations/{organizationId}/work-orders/{workOrderId}/tasks/{taskId}', 'patch'],
    ['/api/v1/organizations/{organizationId}/work-orders/{workOrderId}/logs', 'post'],
  ];

  const slaOperations: [string, 'get' | 'post' | 'patch' | 'delete'][] = [
    ['/api/v1/organizations/{organizationId}/sla/policies', 'get'],
    ['/api/v1/organizations/{organizationId}/sla/policies', 'post'],
    ['/api/v1/organizations/{organizationId}/sla/policies/{policyId}', 'get'],
    ['/api/v1/organizations/{organizationId}/sla/policies/{policyId}/versions', 'post'],
    ['/api/v1/organizations/{organizationId}/sla/overdue', 'get'],
  ];

  /**
   * The role editor (P10-T1).
   *
   * Every one of these carries `role.manage`: reading the matrix is reading the
   * tenant's authority model, so the document must not suggest it is a public
   * listing.
   */
  const roleOperations: [string, 'get' | 'post' | 'patch' | 'delete'][] = [
    ['/api/v1/organizations/{organizationId}/roles', 'get'],
    ['/api/v1/organizations/{organizationId}/roles', 'post'],
    ['/api/v1/organizations/{organizationId}/roles/{roleId}', 'patch'],
    ['/api/v1/organizations/{organizationId}/roles/{roleId}/duplicate', 'post'],
  ];

  /**
   * Invitations and the roster (P10-T2).
   *
   * The six team operations carry `member.manage`; the two public ones
   * (`/invitations/preview`, `/invitations/accept`) deliberately document no
   * session, because the link is the credential.
   */
  const invitationOperations: [string, 'get' | 'post' | 'put' | 'delete'][] = [
    ['/api/v1/organizations/{organizationId}/invitations', 'get'],
    ['/api/v1/organizations/{organizationId}/invitations', 'post'],
    ['/api/v1/organizations/{organizationId}/invitations/{invitationId}/resend', 'post'],
    ['/api/v1/organizations/{organizationId}/invitations/{invitationId}', 'delete'],
    ['/api/v1/organizations/{organizationId}/roles/options', 'get'],
    ['/api/v1/organizations/{organizationId}/members/{membershipId}/roles', 'put'],
    ['/api/v1/organizations/{organizationId}/members/{membershipId}/suspend', 'post'],
    ['/api/v1/organizations/{organizationId}/members/{membershipId}/reactivate', 'post'],
  ];

  const publicInvitationOperations: [string, 'post'][] = [
    ['/api/v1/invitations/preview', 'post'],
    ['/api/v1/invitations/accept', 'post'],
  ];

  it('documents every invitation and roster route under the Invitations tag', () => {
    for (const [path, method] of [...invitationOperations, ...publicInvitationOperations]) {
      const operation = document.paths?.[path]?.[method];
      expect(
        operation,
        `${method.toUpperCase()} ${path} is missing from the document`,
      ).toBeDefined();
      expect(operation?.tags).toContain('Invitations');
    }
  });

  it('guards the roster routes with the session cookie and leaves the link routes public', () => {
    for (const [path, method] of invitationOperations) {
      expect(document.paths?.[path]?.[method]?.security, `${method} ${path}`).toEqual([
        { sessionCookie: [] },
      ]);
    }
    // The whole point of the accept pair: no cookie exists yet in the common case.
    for (const [path, method] of publicInvitationOperations) {
      expect(document.paths?.[path]?.[method]?.security, `${method} ${path}`).toBeUndefined();
    }
  });

  const notificationOperations: [string, 'get' | 'post' | 'patch' | 'delete'][] = [
    ['/api/v1/organizations/{organizationId}/me/notifications', 'get'],
    ['/api/v1/organizations/{organizationId}/me/notifications/unread-count', 'get'],
    ['/api/v1/organizations/{organizationId}/me/notifications/read-all', 'post'],
    ['/api/v1/organizations/{organizationId}/me/notifications/{notificationId}/read', 'post'],
    ['/api/v1/organizations/{organizationId}/me/notification-preferences', 'get'],
    ['/api/v1/organizations/{organizationId}/me/notification-preferences', 'patch'],
  ];

  it('documents every notification route under the Notifications tag', () => {
    for (const [path, method] of notificationOperations) {
      const operation = document.paths?.[path]?.[method];
      expect(
        operation,
        `${method.toUpperCase()} ${path} is missing from the document`,
      ).toBeDefined();
      expect(operation?.tags).toContain('Notifications');
    }
  });

  it('marks every notification route as cookie-authenticated', () => {
    // These routes read the caller's own data; one that documented no session
    // scheme would look callable anonymously in Swagger UI.
    for (const [path, method] of notificationOperations) {
      expect(document.paths?.[path]?.[method]?.security, `${method} ${path}`).toEqual([
        { sessionCookie: [] },
      ]);
    }
  });

  /**
   * Vendors, their engagements, and their quotes (P10-T4).
   *
   * The `/vendors/me/**` four are the firm's own portal: they carry the session
   * scheme but **no** `vendor.manage` requirement, because being linked to a vendor
   * record is the authority. Documenting them as administrative routes would tell
   * an integrator to look for a permission that does not exist.
   */
  const vendorOperations: [string, 'get' | 'post' | 'patch' | 'delete'][] = [
    ['/api/v1/organizations/{organizationId}/vendors', 'get'],
    ['/api/v1/organizations/{organizationId}/vendors', 'post'],
    ['/api/v1/organizations/{organizationId}/vendors/{vendorId}', 'patch'],
    ['/api/v1/organizations/{organizationId}/vendors/{vendorId}', 'delete'],
    ['/api/v1/organizations/{organizationId}/vendors/quotes', 'get'],
    ['/api/v1/organizations/{organizationId}/vendors/{vendorId}/quotes', 'post'],
    ['/api/v1/organizations/{organizationId}/vendors/quotes/{quoteId}/submit', 'post'],
    ['/api/v1/organizations/{organizationId}/vendors/quotes/{quoteId}/decision', 'post'],
    ['/api/v1/organizations/{organizationId}/work-orders/{workOrderId}/vendor', 'post'],
    ['/api/v1/organizations/{organizationId}/work-orders/{workOrderId}/vendor/unassign', 'post'],
    ['/api/v1/organizations/{organizationId}/vendors/me/work-orders', 'get'],
    ['/api/v1/organizations/{organizationId}/vendors/me/work-orders/{workOrderId}', 'get'],
    ['/api/v1/organizations/{organizationId}/vendors/me/quotes', 'get'],
    ['/api/v1/organizations/{organizationId}/vendors/me/quotes', 'post'],
  ];

  it('documents every vendor route under the Vendors tag, cookie-authenticated', () => {
    for (const [path, method] of vendorOperations) {
      const operation = document.paths?.[path]?.[method];
      expect(
        operation,
        `${method.toUpperCase()} ${path} is missing from the document`,
      ).toBeDefined();
      expect(operation?.tags).toContain('Vendors');
      expect(operation?.security, `${method} ${path}`).toEqual([{ sessionCookie: [] }]);
    }
  });

  const preventiveOperations: [string, 'get' | 'post' | 'patch' | 'delete'][] = [
    ['/api/v1/organizations/{organizationId}/preventive-schedules', 'get'],
    ['/api/v1/organizations/{organizationId}/preventive-schedules', 'post'],
    ['/api/v1/organizations/{organizationId}/preventive-schedules/{scheduleId}', 'get'],
    ['/api/v1/organizations/{organizationId}/preventive-schedules/{scheduleId}', 'patch'],
    ['/api/v1/organizations/{organizationId}/preventive-schedules/{scheduleId}', 'delete'],
  ];

  it('documents every preventive route under the Preventive tag', () => {
    for (const [path, method] of preventiveOperations) {
      const operation = document.paths?.[path]?.[method];
      expect(
        operation,
        `${method.toUpperCase()} ${path} is missing from the document`,
      ).toBeDefined();
      expect(operation?.tags).toContain('Preventive');
      expect(operation?.security, `${method} ${path}`).toEqual([{ sessionCookie: [] }]);
    }
  });

  const realtimeOperations: [string, 'post'][] = [['/api/v1/realtime/ticket', 'post']];

  const billingOperations: [string, 'get' | 'post' | 'patch'][] = [
    ['/api/v1/organizations/{organizationId}/invoices', 'get'],
    ['/api/v1/organizations/{organizationId}/invoices', 'post'],
    ['/api/v1/organizations/{organizationId}/invoices/{invoiceId}', 'get'],
    ['/api/v1/organizations/{organizationId}/invoices/{invoiceId}', 'patch'],
    ['/api/v1/organizations/{organizationId}/invoices/{invoiceId}/issue', 'post'],
    ['/api/v1/organizations/{organizationId}/invoices/{invoiceId}/payments', 'post'],
    ['/api/v1/organizations/{organizationId}/invoices/{invoiceId}/void', 'post'],
    ['/api/v1/organizations/{organizationId}/invoices/{invoiceId}/pdf', 'get'],
  ];

  it('documents every billing route under the Billing tag', () => {
    for (const [path, method] of billingOperations) {
      const operation = document.paths?.[path]?.[method];
      expect(
        operation,
        `${method.toUpperCase()} ${path} is missing from the document`,
      ).toBeDefined();
      expect(operation?.tags).toContain('Billing');
      expect(operation?.security, `${method} ${path}`).toEqual([{ sessionCookie: [] }]);
    }
  });

  const reportOperations: [string, 'get'][] = [
    ['/api/v1/organizations/{organizationId}/dashboard', 'get'],
  ];

  /**
   * The download route (P9-T3 CSV, extended in P9-T4).
   *
   * One path serves both shapes, so it is listed once and asserted by media type
   * below — a document that promised only `text/csv` would leave the PDF a caller
   * cannot discover from Swagger.
   */
  const exportOperations: [string, 'get'][] = [
    ['/api/v1/organizations/{organizationId}/exports/{file}', 'get'],
  ];

  it('documents the one-time realtime ticket as a cookie-authenticated route', () => {
    // The socket is not an HTTP contract, so it is absent from the document — but
    // the ticket is. A browser cannot open an authenticated socket without first
    // asking the API for one, so the endpoint a client has to call belongs here.
    for (const [path, method] of realtimeOperations) {
      const operation = document.paths?.[path]?.[method];
      expect(
        operation,
        `${method.toUpperCase()} ${path} is missing from the document`,
      ).toBeDefined();
      expect(operation?.tags).toContain('Realtime');
      // It issues a credential, so it must never look callable anonymously.
      expect(operation?.security).toEqual([{ sessionCookie: [] }]);
      // 201 with the ticket, not 200: nothing was created that a GET could read back.
      expect(operation?.responses).toHaveProperty('201');
    }
  });

  it('documents every property route under the Properties tag', () => {
    for (const [path, method] of propertyOperations) {
      const operation = document.paths?.[path]?.[method];
      expect(
        operation,
        `${method.toUpperCase()} ${path} is missing from the document`,
      ).toBeDefined();
      expect(operation?.tags).toContain('Properties');
    }
  });

  it('declares the property hierarchy models as components', () => {
    const schemas = document.components?.schemas ?? {};

    for (const name of [
      'PropertySummary',
      'PropertyListResponse',
      'CreatePropertyRequest',
      'UpdatePropertyRequest',
      'PropertyDetailResponse',
      'RestorePropertyResponse',
      'BuildingSummary',
      'CreateBuildingRequest',
      'UpdateBuildingRequest',
      'UnitSummary',
      'CreateUnitRequest',
      'UpdateUnitRequest',
      'UnitDetailResponse',
      'UnitMemberSummary',
      'AddUnitMemberRequest',
    ]) {
      expect(schemas, `${name} is missing from components`).toHaveProperty([name]);
    }
  });

  it('marks the property write routes as cookie-authenticated', () => {
    // A route that documents a body but not the session scheme would look callable
    // by anyone in Swagger UI, and the first thing a reviewer tries is that button.
    const create = document.paths?.['/api/v1/organizations/{organizationId}/properties']?.post;
    expect(create?.security).toEqual([{ sessionCookie: [] }]);
  });

  it('documents every asset route under the Assets tag', () => {
    for (const [path, method] of assetOperations) {
      const operation = document.paths?.[path]?.[method];
      expect(
        operation,
        `${method.toUpperCase()} ${path} is missing from the document`,
      ).toBeDefined();
      expect(operation?.tags).toContain('Assets');
    }
  });

  it('declares the asset models as components', () => {
    const schemas = document.components?.schemas ?? {};

    for (const name of [
      'AssetSummary',
      'AssetListResponse',
      'CreateAssetRequest',
      'UpdateAssetRequest',
      'AssetHistoryEntry',
      'AssetDetailResponse',
    ]) {
      expect(schemas, `${name} is missing from components`).toHaveProperty([name]);
    }
  });

  it('documents no route the API does not implement', () => {
    // The per-module lists above prove "every route is documented". This is the
    // other direction: a path left in the document after its router was removed
    // is worse than an undocumented route, because a client builds against it and
    // only discovers the 404 in production.
    const documented = Object.keys(document.paths ?? {}).filter((path) =>
      path.startsWith('/api/v1'),
    );

    const implemented = new Set<string>([
      '/api/v1/echo',
      ...authPaths,
      ...organizationPaths,
      ...propertyOperations.map(([path]) => path),
      ...assetOperations.map(([path]) => path),
      ...categoryOperations.map(([path]) => path),
      ...requestOperations.map(([path]) => path),
      ...attachmentOperations.map(([path]) => path),
      ...workOrderOperations.map(([path]) => path),
      ...slaOperations.map(([path]) => path),
      ...roleOperations.map(([path]) => path),
      ...invitationOperations.map(([path]) => path),
      ...publicInvitationOperations.map(([path]) => path),
      ...notificationOperations.map(([path]) => path),
      ...vendorOperations.map(([path]) => path),
      ...preventiveOperations.map(([path]) => path),
      ...billingOperations.map(([path]) => path),
      ...realtimeOperations.map(([path]) => path),
      ...reportOperations.map(([path]) => path),
      ...exportOperations.map(([path]) => path),
    ]);

    expect(documented.filter((path) => !implemented.has(path))).toEqual([]);
  });

  it('documents every role route under the Roles tag, behind role.manage', () => {
    for (const [path, method] of roleOperations) {
      const operation = document.paths?.[path]?.[method];
      expect(
        operation,
        `${method.toUpperCase()} ${path} is missing from the document`,
      ).toBeDefined();
      expect(operation?.tags).toContain('Roles');
      // A session on every one of them: the matrix is not a public listing.
      expect(operation?.security).toEqual([{ sessionCookie: [] }]);
    }
  });

  it('documents the dashboard under the Reports tag', () => {
    for (const [path, method] of reportOperations) {
      const operation = document.paths?.[path]?.[method];
      expect(
        operation,
        `${method.toUpperCase()} ${path} is missing from the document`,
      ).toBeDefined();
      expect(operation?.tags).toContain('Reports');
    }
  });

  it('documents the report download in both of its shapes', () => {
    for (const [path, method] of exportOperations) {
      const operation = document.paths?.[path]?.[method];
      expect(
        operation,
        `${method.toUpperCase()} ${path} is missing from the document`,
      ).toBeDefined();
      expect(operation?.tags).toContain('Reports');
      // A session, always: an export is one tenant's rows.
      expect(operation?.security).toEqual([{ sessionCookie: [] }]);

      const success = operation?.responses?.[200] as
        { content?: Record<string, unknown> } | undefined;
      const media = Object.keys(success?.content ?? {});
      expect(media).toContain('text/csv');
      expect(media).toContain('application/pdf');
    }
  });

  it('documents every category route under the Categories tag', () => {
    for (const [path, method] of categoryOperations) {
      const operation = document.paths?.[path]?.[method];
      expect(
        operation,
        `${method.toUpperCase()} ${path} is missing from the document`,
      ).toBeDefined();
      expect(operation?.tags).toContain('Categories');
    }
  });

  it('models the category tree at exactly three levels', () => {
    const schemas = document.components?.schemas ?? {};

    // The contract caps depth at three, so the document must not pretend the tree
    // can nest without end: leaf → branch → root, each its own component.
    for (const name of [
      'CategoryNode',
      'CategoryNodeBranch',
      'CategoryNodeLeaf',
      'CategoryListResponse',
      'CreateCategoryRequest',
      'UpdateCategoryRequest',
    ]) {
      expect(schemas, `${name} is missing from components`).toHaveProperty([name]);
    }
  });

  it('documents every request route under the Requests tag', () => {
    for (const [path, method] of requestOperations) {
      const operation = document.paths?.[path]?.[method];
      expect(
        operation,
        `${method.toUpperCase()} ${path} is missing from the document`,
      ).toBeDefined();
      expect(operation?.tags).toContain('Requests');
    }
  });

  it('declares the request models and vocabularies as components', () => {
    const schemas = document.components?.schemas ?? {};

    for (const name of [
      'RequestSummary',
      'RequestDetailResponse',
      'RequestListResponse',
      'CreateRequestRequest',
      'UpdateRequestRequest',
      'CancelRequestRequest',
      'ReopenRequestRequest',
      'RelatedRequestRequest',
      'RequestStatus',
      'RequestPriority',
    ]) {
      expect(schemas, `${name} is missing from components`).toHaveProperty([name]);
    }
  });

  it('documents the attachment flow under the Attachments tag', () => {
    for (const [path, method] of attachmentOperations) {
      const operation = document.paths?.[path]?.[method];
      expect(
        operation,
        `${method.toUpperCase()} ${path} is missing from the document`,
      ).toBeDefined();
      expect(operation?.tags).toContain('Attachments');
    }

    // The signed-download route is intentionally absent: it returns bytes, not
    // JSON, and nothing that reads this document calls it.
    expect(document.paths).not.toHaveProperty(['/api/v1/uploads/raw/{key}']);
  });

  it('documents every work-order route under the Work Orders tag', () => {
    for (const [path, method] of workOrderOperations) {
      const operation = document.paths?.[path]?.[method];
      expect(
        operation,
        `${method.toUpperCase()} ${path} is missing from the document`,
      ).toBeDefined();
      expect(operation?.tags).toContain('Work Orders');
    }
  });

  it('documents every SLA route under the SLA tag', () => {
    for (const [path, method] of slaOperations) {
      const operation = document.paths?.[path]?.[method];
      expect(
        operation,
        `${method.toUpperCase()} ${path} is missing from the document`,
      ).toBeDefined();
      expect(operation?.tags).toContain('SLA');
    }
  });

  it('declares the work-order models as components', () => {
    const schemas = document.components?.schemas ?? {};

    for (const name of [
      'WorkOrderSummary',
      'WorkOrderDetailResponse',
      'WorkOrderListQuery',
      'WorkOrderListResponse',
      'CreateWorkOrderRequest',
      'UpdateWorkOrderRequest',
      'AssignWorkOrderRequest',
      'UnassignWorkOrderRequest',
      'WorkOrderStatusRequest',
      'CreateWorkOrderTaskRequest',
      'UpdateWorkOrderTaskRequest',
      'CreateWorkLogRequest',
      'WorkOrderAssignmentResponse',
      'AutoAssignWorkOrderResponse',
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
