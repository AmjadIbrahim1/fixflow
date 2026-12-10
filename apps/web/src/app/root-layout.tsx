import { Outlet } from 'react-router';

import { AppContextMenu } from '@/components/layout/app-context-menu';
import { DemoBanner } from '@/components/layout/demo-banner';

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
 *
 * **The demo banner sits above the route (P15).** It has to be visible on the
 * landing page and every authentication screen as well as inside the workspace —
 * "why did no email arrive?" is asked at the sign-up form, not in settings — and
 * this is the only place mounted for all of them. The shell keeps `min-h-dvh`, so
 * the strip simply occupies its own height at the top of the page rather than
 * overloading anything or forcing a second layout.
 */
export function RootLayout() {
  return (
    <>
      <DemoBanner />
      <Outlet />
      <AppContextMenu />
    </>
  );
}
