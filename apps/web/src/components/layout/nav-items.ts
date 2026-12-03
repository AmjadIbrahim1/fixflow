import {
  Building2,
  CalendarClock,
  ClipboardList,
  FileText,
  Gauge,
  LayoutDashboard,
  Package,
  Settings,
  ShieldCheck,
  Truck,
  Users,
  Wrench,
} from 'lucide-react';

import type { LucideIcon } from 'lucide-react';

/** A sidebar destination. The translation key keeps labels out of this file. */
export interface NavItem {
  to: string;
  /** i18n key, e.g. `nav.dashboard`. */
  labelKey: string;
  icon: LucideIcon;
  /**
   * Shipped roles that see this destination; omitted means everybody.
   *
   * Keyed on `systemKey` rather than on a permission because the browser is never
   * sent the effective permission set — and inventing one just for the sidebar
   * would make the client a second authority on authorisation. The server still
   * refuses the request; this only keeps a resident from opening a screen that
   * answers 403. A tenant-created role with the same grants will not see the link
   * until the permissions are exposed, which is the cost of the smaller change.
   */
  visibleTo?: readonly string[];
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
  { to: '/app/work-orders', labelKey: 'nav.myWork', icon: Wrench },
  {
    // Both SLA screens read the whole tenant's queue or edit policy, so they are
    // staff-only. The overdue queue answers 403 to a resident, and a link that
    // leads to a refusal is worse than no link.
    to: '/app/sla',
    labelKey: 'nav.sla',
    icon: Gauge,
    visibleTo: ['org_admin', 'manager'],
  },
  { to: '/app/properties', labelKey: 'nav.properties', icon: Building2 },
  { to: '/app/assets', labelKey: 'nav.assets', icon: Package },
  {
    // Reading the matrix is reading the authority model, so only an administrator
    // is offered the screen; anyone else would meet a 403 from the first request
    // (P10-T1).
    to: '/app/settings/roles',
    labelKey: 'nav.roles',
    icon: ShieldCheck,
    visibleTo: ['org_admin'],
  },
  {
    // Vendors are an operations surface: the shipped `org_admin` and `manager`
    // roles hold `vendor.manage` and `quote.approve` (P10-T4), and anyone else
    // would meet a 403 from the first request.
    to: '/app/vendors',
    labelKey: 'nav.vendors',
    icon: Truck,
    visibleTo: ['org_admin', 'manager'],
  },
  {
    // The roster is behind `member.manage`, which the shipped roles grant only to
    // the organization admin (P10-T2).
    to: '/app/settings/members',
    labelKey: 'nav.members',
    icon: Users,
    visibleTo: ['org_admin'],
  },
  {
    // Preventive planning is an operations surface too: `preventive.manage` ships
    // with `org_admin` and `manager` (P10-T5).
    to: '/app/preventive',
    labelKey: 'nav.preventive',
    icon: CalendarClock,
    visibleTo: ['org_admin', 'manager'],
  },
  {
    // Billing is the manager's desk: `invoice.manage` ships with `org_admin` and
    // `manager` (P11-T2), and a resident who opened the link would meet a 403.
    to: '/app/invoices',
    labelKey: 'nav.invoices',
    icon: FileText,
    visibleTo: ['org_admin', 'manager'],
  },
  { to: '/app/settings', labelKey: 'nav.settings', icon: Settings },
];

/** The destinations this caller may see. */
export function navItemsFor(roleKeys: readonly string[]): NavItem[] {
  const held = new Set(roleKeys);
  return NAV_ITEMS.filter(
    (item) => item.visibleTo === undefined || item.visibleTo.some((key) => held.has(key)),
  );
}
