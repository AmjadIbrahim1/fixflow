import { lazy, Suspense } from 'react';
import { createBrowserRouter, Navigate, type RouteObject } from 'react-router';

import { RootLayout } from './root-layout';

import { LoadingScreen } from '@/components/layout/loading-screen';
import { RouteError } from '@/components/layout/route-error';
import { RequireActiveMembership } from '@/features/auth/require-auth';
import { NotFoundPage } from '@/features/misc/not-found-page';

/**
 * Route-level code splitting.
 *
 * Each feature is its own chunk, so the landing page does not pay for the
 * charts and tables a signed-in operations user needs. Shell and error
 * boundaries stay eager: they must render even when a chunk fails to load.
 */
const LandingPage = lazy(() => import('@/features/landing/landing-page'));
const AppShell = lazy(() =>
  import('@/components/layout/app-shell').then((module) => ({ default: module.AppShell })),
);
const NotificationBell = lazy(() =>
  import('@/features/notifications/notification-bell').then((module) => ({
    default: module.NotificationBell,
  })),
);

const LoginPage = lazy(() => import('@/features/auth/login-page'));
const RegisterPage = lazy(() => import('@/features/auth/register-page'));
const VerifyEmailPage = lazy(() => import('@/features/auth/verify-email-page'));
const ForgotPasswordPage = lazy(() => import('@/features/auth/forgot-password-page'));
const ResetPasswordPage = lazy(() => import('@/features/auth/reset-password-page'));
const PendingPage = lazy(() => import('@/features/auth/pending-page'));
const JoinPage = lazy(() => import('@/features/auth/join-page'));
const AcceptInvitationPage = lazy(() => import('@/features/auth/accept-invitation-page'));
const DashboardPage = lazy(() => import('@/features/dashboard/dashboard-page'));
const RequestsPage = lazy(() => import('@/features/requests/requests-page'));
const RequestDetailPage = lazy(() => import('@/features/requests/request-detail-page'));
const WorkOrdersPage = lazy(() => import('@/features/work-orders/work-orders-page'));
const WorkOrderDetailPage = lazy(() => import('@/features/work-orders/work-order-detail-page'));
const PropertiesPage = lazy(() => import('@/features/properties/properties-page'));
const PropertyDetailPage = lazy(() => import('@/features/properties/property-detail-page'));
const UnitDetailPage = lazy(() => import('@/features/properties/unit-detail-page'));
const AssetsPage = lazy(() => import('@/features/assets/assets-page'));
const SlaOverduePage = lazy(() => import('@/features/sla/overdue-page'));
const SlaPoliciesPage = lazy(() => import('@/features/sla/policies-page'));
const SettingsPage = lazy(() => import('@/features/settings/settings-page'));
const OrganizationSettingsPage = lazy(
  () => import('@/features/settings/organization-settings-page'),
);
const RolesPage = lazy(() => import('@/features/settings/roles/roles-page'));
const MembersPage = lazy(() => import('@/features/settings/members/members-page'));
const VendorsPage = lazy(() => import('@/features/vendors/vendors-page'));
const PreventivePage = lazy(() => import('@/features/preventive/preventive-page'));
const BillingPage = lazy(() => import('@/features/billing/billing-page'));
const InvoiceDetailPage = lazy(() => import('@/features/billing/invoice-detail-page'));
const NotificationsPage = lazy(() => import('@/features/notifications/notifications-page'));
const NotificationPreferencesPage = lazy(
  () => import('@/features/notifications/notification-preferences-page'),
);

function withSuspense(node: React.ReactNode) {
  return <Suspense fallback={<LoadingScreen />}>{node}</Suspense>;
}

/**
 * Route table.
 *
 * `/app` holds everything behind the shell. Authentication and the guard land in
 * P3; until then the shell is reachable directly, which keeps the layout
 * reviewable without pretending an auth boundary exists.
 *
 * Every route sits inside `RootLayout`, which mounts the signed-in quick-navigation
 * menu once. The menu is portal-rendered, so it adds no markup to any page.
 */
export const routes: RouteObject[] = [
  {
    element: <RootLayout />,
    errorElement: <RouteError />,
    children: [
      {
        path: '/',
        element: withSuspense(<LandingPage />),
        errorElement: <RouteError />,
      },
      {
        path: '/login',
        element: withSuspense(<LoginPage />),
        errorElement: <RouteError />,
      },
      {
        path: '/register',
        element: withSuspense(<RegisterPage />),
        errorElement: <RouteError />,
      },
      {
        path: '/verify-email',
        element: withSuspense(<VerifyEmailPage />),
        errorElement: <RouteError />,
      },
      {
        path: '/forgot-password',
        element: withSuspense(<ForgotPasswordPage />),
        errorElement: <RouteError />,
      },
      {
        path: '/reset-password',
        element: withSuspense(<ResetPasswordPage />),
        errorElement: <RouteError />,
      },
      {
        // Both of these need a session but not an active membership, which is exactly
        // why they sit outside `/app`: the guard there would bounce them back here.
        path: '/pending',
        element: withSuspense(<PendingPage />),
        errorElement: <RouteError />,
      },
      {
        path: '/join',
        element: withSuspense(<JoinPage />),
        errorElement: <RouteError />,
      },
      {
        // Public on purpose: the person accepting an invitation usually has no
        // account yet, and the token in the link is the credential (P10-T2).
        path: '/accept-invitation',
        element: withSuspense(<AcceptInvitationPage />),
        errorElement: <RouteError />,
      },
      {
        path: '/app',
        element: (
          <RequireActiveMembership>
            <AppShell
              notifications={
                <Suspense fallback={null}>
                  <NotificationBell />
                </Suspense>
              }
            />
          </RequireActiveMembership>
        ),
        errorElement: <RouteError />,
        children: [
          // `/app` is not its own screen: it redirects so the sidebar can highlight
          // "Dashboard" on one URL. Rendering the page at both paths would leave the
          // nav with no active item whenever the user landed on the bare `/app`.
          { index: true, element: <Navigate to="/app/dashboard" replace /> },
          { path: 'dashboard', element: withSuspense(<DashboardPage />) },
          { path: 'requests', element: withSuspense(<RequestsPage />) },
          { path: 'requests/:requestId', element: withSuspense(<RequestDetailPage />) },
          { path: 'work-orders', element: withSuspense(<WorkOrdersPage />) },
          {
            path: 'work-orders/:workOrderId',
            element: withSuspense(<WorkOrderDetailPage />),
          },
          { path: 'properties', element: withSuspense(<PropertiesPage />) },
          { path: 'properties/:propertyId', element: withSuspense(<PropertyDetailPage />) },
          { path: 'units/:unitId', element: withSuspense(<UnitDetailPage />) },
          { path: 'assets', element: withSuspense(<AssetsPage />) },
          { path: 'vendors', element: withSuspense(<VendorsPage />) },
          { path: 'preventive', element: withSuspense(<PreventivePage />) },
          { path: 'invoices', element: withSuspense(<BillingPage />) },
          { path: 'invoices/:invoiceId', element: withSuspense(<InvoiceDetailPage />) },
          { path: 'sla', element: withSuspense(<SlaOverduePage />) },
          { path: 'sla/policies', element: withSuspense(<SlaPoliciesPage />) },
          // The bell's panel shows the last few rows; this is the full inbox. Both
          // live behind the same guard as the rest of `/app`.
          { path: 'notifications', element: withSuspense(<NotificationsPage />) },
          { path: 'settings', element: withSuspense(<SettingsPage />) },
          { path: 'settings/organization', element: withSuspense(<OrganizationSettingsPage />) },
          // The role editor lives under settings so the sidebar keeps one entry per
          // area; P10-T3 gives `/app/settings` its own hub that links here.
          { path: 'settings/roles', element: withSuspense(<RolesPage />) },
          { path: 'settings/members', element: withSuspense(<MembersPage />) },
          {
            path: 'settings/notifications',
            element: withSuspense(<NotificationPreferencesPage />),
          },
        ],
      },
      {
        path: '*',
        element: <NotFoundPage />,
      },
    ],
  },
];

export function createAppRouter() {
  return createBrowserRouter(routes);
}
