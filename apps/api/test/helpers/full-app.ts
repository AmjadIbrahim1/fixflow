import { InMemoryStorageDriver, type StorageDriver } from '@fixflow/shared/storage';

import { InMemoryEmailQueue } from '../../src/lib/email-queue.js';
import { AssetService } from '../../src/modules/assets/service.js';
import { AttachmentService } from '../../src/modules/attachments/service.js';
import { AuthService } from '../../src/modules/auth/service.js';
import { SessionCookie } from '../../src/modules/auth/session-cookie.js';
import { SessionStore } from '../../src/modules/auth/session-store.js';
import { BillingService } from '../../src/modules/billing/service.js';
import { CategoryService } from '../../src/modules/categories/service.js';
import { SandboxService } from '../../src/modules/demo/service.js';
import { InvitationService } from '../../src/modules/invitations/service.js';
import { ActivityService } from '../../src/modules/maintenance/activity.js';
import { CommentService } from '../../src/modules/maintenance/comments.js';
import { MaintenanceService } from '../../src/modules/maintenance/service.js';
import { MembershipService } from '../../src/modules/memberships/service.js';
import { NotificationService } from '../../src/modules/notifications/service.js';
import { OrganizationService } from '../../src/modules/organizations/service.js';
import { OrganizationSettingsService } from '../../src/modules/organizations/settings.js';
import { PreventiveService } from '../../src/modules/preventive/service.js';
import { PropertyService } from '../../src/modules/properties/service.js';
import { DashboardService } from '../../src/modules/reports/dashboard.js';
import { CsvExportService } from '../../src/modules/reports/export-csv.js';
import { PdfExportService } from '../../src/modules/reports/export-pdf.js';
import { RoleService } from '../../src/modules/roles/service.js';
import { SlaService } from '../../src/modules/sla/service.js';
import { VendorService } from '../../src/modules/vendors/service.js';
import { WorkOrderService } from '../../src/modules/work-orders/service.js';

import { createTestApp } from './app.js';
import { FakeRedis } from './fake-redis.js';
import { createTenantFlow, type TenantFlow } from './tenant-flow.js';

import type { ApiDependencies } from '../../src/routes/api.js';
import type { Database } from '@fixflow/db';
import type { Express } from 'express';

/**
 * A fully wired API for the integration suite (P12-T2).
 *
 * The transport tests build only the module they probe, which keeps them fast
 * and makes the dependency visible. A route-authorization sweep is the opposite
 * question: "is every mounted module guarded?" — so it needs every module
 * mounted, or the path answers 404 and proves nothing.
 *
 * Storage is in memory and the PDF renderer is a stub; no request in this helper
 * is expected to reach either, because the sweep stops at the authorisation
 * middleware. If a route is missing its guard, the handler runs and fails loudly
 * rather than turning the gap into a passing 404.
 */
const APP_ORIGIN = 'https://app.fixflow.test';
const SESSION_SECRET = 'test-session-secret-at-least-32-characters';

class StubRenderer {
  async render(): Promise<Uint8Array> {
    return new TextEncoder().encode('%PDF-1.4\nstub');
  }

  async close(): Promise<void> {}
}

export interface FullTestApp {
  app: Express;
  flow: TenantFlow;
  emailQueue: InMemoryEmailQueue;
  storage: StorageDriver;
}

export function createFullTestApp(db: Database): FullTestApp {
  const emailQueue = new InMemoryEmailQueue();
  const storage = new InMemoryStorageDriver();
  const renderer = new StubRenderer();
  const sessions = new SessionStore(new FakeRedis(), { ttlSeconds: 3_600 });

  const organizations = new OrganizationService({ db, sessions });
  const memberships = new MembershipService({
    db,
    sessions,
    emailQueue,
    webBaseUrl: APP_ORIGIN,
  });
  const maintenance = new MaintenanceService({ db });

  const dependencies: ApiDependencies = {
    auth: new AuthService({ db, emailQueue, sessions, webBaseUrl: APP_ORIGIN }),
    organizations,
    organizationSettings: new OrganizationSettingsService({ db, sessions }),
    memberships,
    invitations: new InvitationService({
      db,
      members: memberships,
      emailQueue,
      webBaseUrl: APP_ORIGIN,
    }),
    properties: new PropertyService({ db }),
    assets: new AssetService({ db }),
    attachments: new AttachmentService({ db, storage }),
    categories: new CategoryService({ db }),
    workOrders: new WorkOrderService({ db }),
    sla: new SlaService({ db }),
    roles: new RoleService({ db }),
    vendors: new VendorService({ db }),
    preventive: new PreventiveService({ db }),
    billing: new BillingService({ db, renderer, storage }),
    reports: new DashboardService({ db }),
    exports: new CsvExportService({ db, storage }),
    pdf: new PdfExportService({ db, renderer }),
    notifications: new NotificationService({ db }),
    comments: new CommentService({ db }),
    activity: new ActivityService({ db }),
    maintenance,
    /**
     * The sandbox is enabled in the full test app so the demo route exists for the
     * route-authorization sweep — it is the one public, state-creating route, and
     * a sweep that never sees it would be silent about the one that needs a
     * deliberate review.
     */
    demo: new SandboxService({ db, enabled: true }),
    sessionCookie: new SessionCookie({
      name: 'ff_session',
      secret: SESSION_SECRET,
      secure: false,
      maxAgeSeconds: 3_600,
    }),
  };

  const app = createTestApp({
    env: { corsOrigins: [APP_ORIGIN] },
    dependencies,
    enableDocs: false,
  });

  return { app, flow: createTenantFlow(app, emailQueue), emailQueue, storage };
}
