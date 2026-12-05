import { Outlet } from 'react-router';

import { AppContextMenu } from '@/components/layout/app-context-menu';

/**
 * The root layout (2026-12-05).
 *
 * It exists for one reason: the signed-in quick-navigation menu has to be
 * available on **every** page, including the landing page, and a router hook like
 * `useNavigate` only works inside the router. Mounting the menu here — between
 * `RouterProvider` and the matched route — gives it the router, the session, and a
 * single instance for the whole application.
 *
 * Everything else is the matched route, untouched.
 */
export function RootLayout() {
  return (
    <>
      <Outlet />
      <AppContextMenu />
    </>
  );
}
