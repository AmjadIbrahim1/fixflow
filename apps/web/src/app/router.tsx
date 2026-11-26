import { lazy, Suspense } from 'react';
import { createBrowserRouter, type RouteObject } from 'react-router';

import { AppShell } from '@/components/layout/app-shell';
import { LoadingScreen } from '@/components/layout/loading-screen';
import { RouteError } from '@/components/layout/route-error';
import { NotFoundPage } from '@/features/misc/not-found-page';

/**
 * Route-level code splitting.
 *
 * Each feature is its own chunk, so the landing page does not pay for the
 * charts and tables a signed-in operations user needs. Shell and error
 * boundaries stay eager: they must render even when a chunk fails to load.
 */
const LandingPage = lazy(() => import('@/features/landing/landing-page'));
const LoginPage = lazy(() => import('@/features/auth/login-page'));
const DashboardPage = lazy(() => import('@/features/dashboard/dashboard-page'));
const RequestsPage = lazy(() => import('@/features/requests/requests-page'));
const WorkOrdersPage = lazy(() => import('@/features/work-orders/work-orders-page'));
const PropertiesPage = lazy(() => import('@/features/properties/properties-page'));
const AssetsPage = lazy(() => import('@/features/assets/assets-page'));
const SettingsPage = lazy(() => import('@/features/settings/settings-page'));

function withSuspense(node: React.ReactNode) {
  return <Suspense fallback={<LoadingScreen />}>{node}</Suspense>;
}

/**
 * Route table.
 *
 * `/app` holds everything behind the shell. Authentication and the guard land in
 * P3; until then the shell is reachable directly, which keeps the layout
 * reviewable without pretending an auth boundary exists.
 */
export const routes: RouteObject[] = [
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
    path: '/app',
    element: <AppShell />,
    errorElement: <RouteError />,
    children: [
      { index: true, element: withSuspense(<DashboardPage />) },
      { path: 'dashboard', element: withSuspense(<DashboardPage />) },
      { path: 'requests', element: withSuspense(<RequestsPage />) },
      { path: 'work-orders', element: withSuspense(<WorkOrdersPage />) },
      { path: 'properties', element: withSuspense(<PropertiesPage />) },
      { path: 'assets', element: withSuspense(<AssetsPage />) },
      { path: 'settings', element: withSuspense(<SettingsPage />) },
    ],
  },
  {
    path: '*',
    element: <NotFoundPage />,
  },
];

export function createAppRouter() {
  return createBrowserRouter(routes);
}
