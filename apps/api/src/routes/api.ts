import { AppError } from '@fixflow/shared';
import { Router, type RequestHandler } from 'express';

import { rejectTenantInBody } from '../middleware/tenant-in-body.js';
import { createAssetsRouter } from '../modules/assets/routes.js';
import {
  createAttachmentsRouter,
  createSignedDownloadRouter,
} from '../modules/attachments/routes.js';
import { createAuthRouter } from '../modules/auth/routes.js';
import { createBillingRouter } from '../modules/billing/routes.js';
import { createCategoriesRouter } from '../modules/categories/routes.js';
import { createDemoRouter, type SandboxPort } from '../modules/demo/routes.js';
import {
  createOrganizationInvitationsRouter,
  createPublicInvitationsRouter,
} from '../modules/invitations/routes.js';
import { createMaintenanceRouter } from '../modules/maintenance/routes.js';
import {
  createMembershipsRouter,
  createOrganizationMembersRouter,
} from '../modules/memberships/routes.js';
import { createNotificationRouter } from '../modules/notifications/routes.js';
import { createOrganizationsRouter } from '../modules/organizations/routes.js';
import { createOrganizationSettingsRouter } from '../modules/organizations/settings-routes.js';
import { createPreventiveRouter } from '../modules/preventive/routes.js';
import { createPropertiesRouter } from '../modules/properties/routes.js';
import { createExportDownloadRouter, createReportsRouter } from '../modules/reports/routes.js';
import { createRolesRouter } from '../modules/roles/routes.js';
import { createSlaRouter } from '../modules/sla/routes.js';
import { createVendorsRouter } from '../modules/vendors/routes.js';
import { createWorkOrderRouter } from '../modules/work-orders/routes.js';
import { createRealtimeRouter } from '../realtime/routes.js';

import type { AssetService } from '../modules/assets/service.js';
import type { AttachmentService } from '../modules/attachments/service.js';
import type { AuthService } from '../modules/auth/service.js';
import type { SessionCookie } from '../modules/auth/session-cookie.js';
import type { BillingService } from '../modules/billing/service.js';
import type { CategoryService } from '../modules/categories/service.js';
import type { InvitationService } from '../modules/invitations/service.js';
import type { ActivityService } from '../modules/maintenance/activity.js';
import type { CommentService } from '../modules/maintenance/comments.js';
import type { MaintenanceService } from '../modules/maintenance/service.js';
import type { MembershipService } from '../modules/memberships/service.js';
import type { NotificationService } from '../modules/notifications/service.js';
import type { OrganizationService } from '../modules/organizations/service.js';
import type { OrganizationSettingsService } from '../modules/organizations/settings.js';
import type { PreventiveService } from '../modules/preventive/service.js';
import type { PropertyService } from '../modules/properties/service.js';
import type { DashboardService } from '../modules/reports/dashboard.js';
import type { CsvExportService } from '../modules/reports/export-csv.js';
import type { PdfExportService } from '../modules/reports/export-pdf.js';
import type { RoleService } from '../modules/roles/service.js';
import type { SlaService } from '../modules/sla/service.js';
import type { VendorService } from '../modules/vendors/service.js';
import type { WorkOrderService } from '../modules/work-orders/service.js';
import type { RealtimeTicketStore } from '../realtime/tickets.js';

/**
 * Services the API needs, injected at the composition root.
 *
 * Modules take their dependencies explicitly rather than reaching for a
 * singleton, which is what lets the integration tests build the same router with
 * a database in a container and a recording email queue.
 *
 * Each module is optional only because most tests exercise transport and probe
 * behaviour without a full stack. When one is missing its routes answer 500
 * `INTERNAL_ERROR` instead of 404 — a deployment that forgot to wire a module
 * should say so loudly, not look like a typo in the URL.
 */
export interface ApiDependencies {
  auth?: AuthService;
  organizations?: OrganizationService;
  /**
   * The organization's own settings and its deletion (P10-T3). Mounted on the
   * same `/organizations` prefix as `organizations`: this router owns the tenancy
   * paths (`/:organizationId/settings`, `/resolve/:slug`), the other owns the
   * collection (`/search`, `POST /`).
   */
  organizationSettings?: OrganizationSettingsService;
  memberships?: MembershipService;
  /** Invitations: the admin surface and the public accept path (P10-T2). */
  invitations?: InvitationService;
  properties?: PropertyService;
  assets?: AssetService;
  attachments?: AttachmentService;
  categories?: CategoryService;
  maintenance?: MaintenanceService;
  comments?: CommentService;
  activity?: ActivityService;
  workOrders?: WorkOrderService;
  sla?: SlaService;
  /** The operations dashboard (P9-T1). */
  reports?: DashboardService;
  /** CSV exports, inline and stored (P9-T3). */
  exports?: CsvExportService;
  /** Printable reports through a headless browser (P9-T4). */
  pdf?: PdfExportService;
  notifications?: NotificationService;
  /** The role editor: roles, their permission matrix, and duplication (P10-T1). */
  roles?: RoleService;
  /** Vendors, their engagements, and their quotes (P10-T4). */
  vendors?: VendorService;
  /** Preventive maintenance schedules (P10-T5). */
  preventive?: PreventiveService;
  /** Invoices, payments, and the issue snapshot (P11-T2). */
  billing?: BillingService;
  /**
   * The sandbox demo (P13-T6). Mounted as `POST /demo/sandbox`, without a session
   * guard: the visitor has no account yet. Absent on a deployment that does not
   * run a demo, and the route then answers 404.
   */
  demo?: SandboxPort;
  /** One-time socket tickets (P8-T4). Mounted as `POST /realtime/ticket`. */
  realtimeTickets?: RealtimeTicketStore;
  /** Required alongside the modules: their routes set and clear the session cookie. */
  sessionCookie?: SessionCookie;
}

/**
 * The versioned API router.
 *
 * Module routers (auth, organizations, memberships, properties, requests, work
 * orders, …) are mounted here as each one lands. Keeping a real mounted router
 * from the start means the prefix, the 404 boundary, and the OpenAPI base path
 * all stay consistent.
 *
 * `/organizations/:organizationId/members` is mounted *after* `/organizations`:
 * the organizations router has no route matching the longer path, so it calls
 * `next()` and both trees can share the prefix.
 */
export function createApiRouter(dependencies: ApiDependencies = {}): Router {
  const router = Router();

  // Before any route: a request that names its own tenant is refused rather than
  // handled with the field ignored (Global Constraint 4, `400 TENANT_IN_BODY`).
  router.use(rejectTenantInBody);

  /**
   * Echoes the parsed JSON body back.
   *
   * Exists so transport-level behaviour (body limits, malformed JSON, content
   * type handling) can be exercised end to end, and so the served OpenAPI
   * document has one route whose schema is generated rather than hand-written.
   * It reads nothing and stores nothing.
   */
  router.post('/echo', (req, res) => {
    res.status(200).json({ received: req.body ?? null });
  });

  const {
    auth,
    organizations,
    organizationSettings,
    memberships,
    invitations,
    properties,
    assets,
    attachments,
    categories,
    maintenance,
    comments,
    activity,
    workOrders,
    sla,
    reports,
    exports,
    pdf,
    notifications,
    realtimeTickets,
    sessionCookie,
    roles,
    vendors,
    preventive,
    billing,
    demo,
  } = dependencies;

  /**
   * The sandbox (P13-T6). Public on purpose: the visitor has no session, and the
   * service is what refuses when demo mode is off.
   */
  if (demo !== undefined) {
    router.use('/demo', createDemoRouter(demo));
  }

  // Signed download links are opened by an `<img>`, which carries no session
  // cookie, so this router verifies the HMAC on the URL instead of the session.
  if (attachments !== undefined) {
    router.use(createSignedDownloadRouter(attachments));
  }

  router.use(
    '/auth',
    auth !== undefined && sessionCookie !== undefined
      ? createAuthRouter(auth, { cookie: sessionCookie })
      : unconfiguredModule('auth'),
  );

  router.use(
    '/organizations',
    organizations !== undefined && sessionCookie !== undefined
      ? createOrganizationsRouter(organizations, { cookie: sessionCookie })
      : unconfiguredModule('organizations'),
  );

  /**
   * The tenant's own settings, and the public slug resolver (P10-T3).
   *
   * Mounted after the collection router above. Both use `/organizations`, and
   * Express tries them in order: `/search` and `POST /` are answered first, then
   * this one sees `/:organizationId/settings`, `DELETE /:organizationId`, and
   * `/resolve/:slug`.
   */
  if (organizationSettings !== undefined && memberships !== undefined && sessionCookie) {
    router.use(
      '/organizations',
      createOrganizationSettingsRouter(organizationSettings, {
        cookie: sessionCookie,
        members: memberships,
      }),
    );
  }

  router.use(
    '/organizations/:organizationId/members',
    memberships !== undefined && sessionCookie !== undefined
      ? createOrganizationMembersRouter(memberships, { cookie: sessionCookie })
      : unconfiguredModule('memberships'),
  );

  router.use(
    '/memberships',
    memberships !== undefined && sessionCookie !== undefined
      ? createMembershipsRouter(memberships, { cookie: sessionCookie })
      : unconfiguredModule('memberships'),
  );

  /**
   * The public invitation surface (P10-T2).
   *
   * Mounted without a session guard because the token is the credential: the
   * person accepting has no account yet in the common case. `/preview` and
   * `/accept` are the only two routes there, and neither reads a tenant without
   * the token-scoped policy (`withInvitationToken`).
   */
  if (invitations !== undefined) {
    router.use('/invitations', createPublicInvitationsRouter(invitations));
  }

  router.use(
    '/organizations/:organizationId/invitations',
    invitations !== undefined && sessionCookie !== undefined
      ? createOrganizationInvitationsRouter(invitations, { cookie: sessionCookie })
      : unconfiguredModule('invitations'),
  );

  // The socket's only HTTP surface: a one-time ticket for the handshake (R14).
  // Not nested under an organization: the tenant is the session's active one.
  if (realtimeTickets !== undefined && memberships !== undefined && sessionCookie !== undefined) {
    router.use(
      '/realtime',
      createRealtimeRouter({
        cookie: sessionCookie,
        members: memberships,
        tickets: realtimeTickets,
      }),
    );
  }

  /**
   * Everything scoped to one organization: properties, buildings, units, assets,
   * categories, and the people linked to a unit.
   *
   * Two routing constraints shape this block, and both have already bitten once:
   *
   *  1. It is mounted **after** `/organizations` and
   *     `/organizations/:organizationId/members`: the prefix matches any second
   *     segment, so mounting it first would swallow `GET /organizations/search`
   *     (as an organization whose id is the word "search").
   *  2. Each module is mounted **only when configured**, with no
   *     `unconfiguredModule` fallback. A fallback here answers 500 for *every*
   *     path the configured siblings do not own — including the 404 a typo
   *     deserves, and including another module's routes when a caller (a test, a
   *     future deployment) wires one module and not the others. The loud-500 rule
   *     still applies where it is unambiguous: `/auth`, `/organizations`, and
   *     `/memberships` each own their whole prefix.
   */
  if (properties !== undefined && memberships !== undefined && sessionCookie !== undefined) {
    router.use(
      '/organizations/:organizationId',
      createPropertiesRouter(properties, { cookie: sessionCookie, members: memberships }),
    );
  }

  if (assets !== undefined && memberships !== undefined && sessionCookie !== undefined) {
    router.use(
      '/organizations/:organizationId',
      createAssetsRouter(assets, { cookie: sessionCookie, members: memberships }),
    );
  }

  if (attachments !== undefined && memberships !== undefined && sessionCookie !== undefined) {
    router.use(
      '/organizations/:organizationId',
      createAttachmentsRouter(attachments, { cookie: sessionCookie, members: memberships }),
    );
  }

  if (
    maintenance !== undefined &&
    comments !== undefined &&
    activity !== undefined &&
    memberships !== undefined &&
    sessionCookie !== undefined
  ) {
    router.use(
      '/organizations/:organizationId',
      createMaintenanceRouter(maintenance, comments, activity, {
        cookie: sessionCookie,
        members: memberships,
      }),
    );
  }

  if (categories !== undefined && memberships !== undefined && sessionCookie !== undefined) {
    router.use(
      '/organizations/:organizationId',
      createCategoriesRouter(categories, { cookie: sessionCookie, members: memberships }),
    );
  }

  if (workOrders !== undefined && memberships !== undefined && sessionCookie !== undefined) {
    router.use(
      '/organizations/:organizationId',
      createWorkOrderRouter(workOrders, { cookie: sessionCookie, members: memberships }),
    );
  }

  /**
   * Vendors, their engagements, and their quotes (P10-T4).
   *
   * Mounted on the same organization prefix and after the work-order router:
   * `/vendors/**` is a prefix nothing else owns, and
   * `/work-orders/:workOrderId/vendor*` are paths the work-order router declines,
   * so Express falls through to this one.
   */
  if (vendors !== undefined && memberships !== undefined && sessionCookie !== undefined) {
    router.use(
      '/organizations/:organizationId',
      createVendorsRouter(vendors, { cookie: sessionCookie, members: memberships }),
    );
  }

  /**
   * Preventive maintenance schedules (P10-T5).
   *
   * `/preventive-schedules` is a prefix nothing else owns. Generation is not here:
   * it is the worker's periodic scan, so a schedule keeps firing whether or not
   * anybody has the screen open.
   */
  if (preventive !== undefined && memberships !== undefined && sessionCookie !== undefined) {
    router.use(
      '/organizations/:organizationId',
      createPreventiveRouter(preventive, { cookie: sessionCookie, members: memberships }),
    );
  }

  /**
   * Invoices and their payments (P11-T2).
   *
   * `/invoices/**` is a prefix nothing else owns. The router is mounted only when
   * the service is configured: a deployment without billing answers a 404 for a
   * path it never implemented, not a misleading 500.
   */
  if (billing !== undefined && memberships !== undefined && sessionCookie !== undefined) {
    router.use(
      '/organizations/:organizationId',
      createBillingRouter(billing, { cookie: sessionCookie, members: memberships }),
    );
  }

  if (notifications !== undefined && memberships !== undefined && sessionCookie !== undefined) {
    router.use(
      '/organizations/:organizationId',
      createNotificationRouter(notifications, { cookie: sessionCookie, members: memberships }),
    );
  }

  if (sla !== undefined && memberships !== undefined && sessionCookie !== undefined) {
    router.use(
      '/organizations/:organizationId',
      createSlaRouter(sla, { cookie: sessionCookie, members: memberships }),
    );
  }

  if (roles !== undefined && memberships !== undefined && sessionCookie !== undefined) {
    router.use(
      '/organizations/:organizationId',
      createRolesRouter(roles, { cookie: sessionCookie, members: memberships }),
    );
  }

  if (reports !== undefined && memberships !== undefined && sessionCookie !== undefined) {
    router.use(
      '/organizations/:organizationId',
      createReportsRouter(reports, {
        cookie: sessionCookie,
        members: memberships,
        ...(exports === undefined ? {} : { exports }),
        ...(pdf === undefined ? {} : { pdf }),
      }),
    );
  }

  /**
   * A stored export's signed link, mounted at the API root for the same reason the
   * attachment link is: it is opened by a browser following a URL from an email,
   * and it carries no session cookie. The signature is the authority, and it is
   * verified against the key and the expiry, so a client cannot extend the window.
   */
  if (exports !== undefined) {
    router.use(createExportDownloadRouter(exports));
  }

  return router;
}

function unconfiguredModule(name: string): RequestHandler {
  return (_req, _res, next) => {
    next(
      new AppError('INTERNAL_ERROR', 500, `The ${name} module is not configured on this server.`),
    );
  };
}
