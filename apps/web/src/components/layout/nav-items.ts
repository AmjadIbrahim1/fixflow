import { Building2, ClipboardList, LayoutDashboard, Package, Settings, Wrench } from 'lucide-react';

import type { LucideIcon } from 'lucide-react';

/** A sidebar destination. The translation key keeps labels out of this file. */
export interface NavItem {
  to: string;
  /** i18n key, e.g. `nav.dashboard`. */
  labelKey: string;
  icon: LucideIcon;
}

/**
 * Primary navigation.
 *
 * Ordered by how often an operations user opens each screen, not
 * alphabetically: the queue first, then the board, then the reference data that
 * is visited occasionally. Technician-only "My work" is added per role at
 * render time rather than hidden with CSS.
 */
export const NAV_ITEMS: NavItem[] = [
  { to: '/app/dashboard', labelKey: 'nav.dashboard', icon: LayoutDashboard },
  { to: '/app/requests', labelKey: 'nav.requests', icon: ClipboardList },
  { to: '/app/work-orders', labelKey: 'nav.workOrders', icon: Wrench },
  { to: '/app/properties', labelKey: 'nav.properties', icon: Building2 },
  { to: '/app/assets', labelKey: 'nav.assets', icon: Package },
  { to: '/app/settings', labelKey: 'nav.settings', icon: Settings },
];
