import { DEFAULT_LOCALE, LOCALES, type Locale } from './locale.js';

/**
 * The tenant configuration a manager can change (P10-T3).
 *
 * It lives in `organizations.settings` (jsonb) rather than in a column per
 * setting, which is what that column was created for: branding, toggles, and
 * working hours are the kind of configuration that grows, and a migration per
 * switch is how a settings table becomes a second schema nobody reviews.
 *
 * The trade jsonb makes is type safety, and this file pays it back: every reader
 * goes through `readOrganizationSettings`, which validates key by key and
 * substitutes the documented default for anything malformed. That matters
 * because the column is written by more than one code path (organization
 * creation, the settings screen, a future import), and a value typed by hand in
 * a psql session must not be able to make auto-assignment read `NaN` as a cap.
 *
 * Timezone is deliberately **not** here: `organizations.timezone` already holds
 * it as a real column, because SLA deadlines and report boundaries are computed
 * from it and a computed-from value is not configuration.
 */

export interface OrganizationSettings {
  /** The language a new member's UI starts in (edgeCases Q74). */
  defaultLocale: Locale;
  /**
   * Whether asking to join creates a `pending` row a manager must approve
   * (edgeCases Q9) or an `active` one straight away.
   */
  joinApprovalRequired: boolean;
  /** Whether a new work order is staffed automatically (P6-T4). */
  autoAssignWorkOrders: boolean;
  /** Live work orders one technician may hold before assignment warns (Q52). */
  maxOpenWorkOrdersPerTechnician: number;
}

/** How many open work orders one technician takes before the cap refuses more. */
export const DEFAULT_MAX_OPEN_WORK_ORDERS = 10;

/**
 * The highest cap the settings screen will accept.
 *
 * A cap in the hundreds is not a policy, it is "no cap" typed into a field that
 * promises one, and auto-assignment would then hand every job to whoever comes
 * first in the member list. Fifty is already more than one person can work.
 */
export const MAX_OPEN_WORK_ORDERS_LIMIT = 50;

/**
 * The defaults a tenant starts with.
 *
 * `joinApprovalRequired` defaults to **true**: a building's roster is not a
 * self-service list, and an organization that wants open enrolment can say so.
 * `autoAssignWorkOrders` defaults to **false**, because staffing a job is a
 * decision about a person's day and the product should not start making it
 * before anybody asks.
 */
export const DEFAULT_ORGANIZATION_SETTINGS: OrganizationSettings = {
  defaultLocale: DEFAULT_LOCALE,
  joinApprovalRequired: true,
  autoAssignWorkOrders: false,
  maxOpenWorkOrdersPerTechnician: DEFAULT_MAX_OPEN_WORK_ORDERS,
};

function isLocale(value: unknown): value is Locale {
  return typeof value === 'string' && (LOCALES as readonly string[]).includes(value);
}

/**
 * Whether a cap is usable: a positive integer inside the documented limit.
 *
 * Exported because the settings service needs the same rule for an incoming
 * patch that the reader applies to a stored row; two copies would eventually
 * disagree about whether `0` means "unlimited" or "nobody".
 */
export function isValidWorkOrderCap(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value > 0 &&
    value <= MAX_OPEN_WORK_ORDERS_LIMIT
  );
}

/**
 * Reads the tenant settings out of a stored jsonb value.
 *
 * Lenient on purpose: an unrecognised key is ignored, and a key of the wrong
 * type falls back to its default instead of throwing. A settings screen that
 * answered 500 because somebody wrote a string where a number belonged would
 * take the whole administration surface down over one bad row.
 */
export function readOrganizationSettings(raw: unknown): OrganizationSettings {
  const source = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};

  return {
    defaultLocale: isLocale(source['defaultLocale'])
      ? source['defaultLocale']
      : DEFAULT_ORGANIZATION_SETTINGS.defaultLocale,
    joinApprovalRequired:
      typeof source['joinApprovalRequired'] === 'boolean'
        ? source['joinApprovalRequired']
        : DEFAULT_ORGANIZATION_SETTINGS.joinApprovalRequired,
    autoAssignWorkOrders:
      typeof source['autoAssignWorkOrders'] === 'boolean'
        ? source['autoAssignWorkOrders']
        : DEFAULT_ORGANIZATION_SETTINGS.autoAssignWorkOrders,
    maxOpenWorkOrdersPerTechnician: isValidWorkOrderCap(source['maxOpenWorkOrdersPerTechnician'])
      ? source['maxOpenWorkOrdersPerTechnician']
      : DEFAULT_ORGANIZATION_SETTINGS.maxOpenWorkOrdersPerTechnician,
  };
}

/**
 * The stored value after applying a patch: only the keys present are replaced.
 *
 * Merging rather than replacing is what lets the column keep settings this
 * version does not know about yet — a newer deployment's key, or a hand-written
 * one — without an older screen silently deleting it.
 */
export function mergeOrganizationSettings(
  raw: unknown,
  patch: Partial<OrganizationSettings>,
): OrganizationSettings {
  const current = readOrganizationSettings(raw);
  const stored =
    raw !== null && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};

  return {
    // Preserve keys this version does not know about. The comment above is a
    // promise, and the sandbox expiry lives in one of them: rebuilding from only
    // the four typed keys erased `settings.sandbox` on any settings save.
    ...stored,
    defaultLocale: patch.defaultLocale ?? current.defaultLocale,
    joinApprovalRequired: patch.joinApprovalRequired ?? current.joinApprovalRequired,
    autoAssignWorkOrders: patch.autoAssignWorkOrders ?? current.autoAssignWorkOrders,
    maxOpenWorkOrdersPerTechnician:
      patch.maxOpenWorkOrdersPerTechnician ?? current.maxOpenWorkOrdersPerTechnician,
  };
}

/**
 * Whether a string names a time zone the runtime knows.
 *
 * The check is `Intl`'s own: a zone is valid exactly when `Intl` can format in
 * it, so the rule cannot drift from the engine that will compute every deadline
 * from it. A free-text field validated against a hard-coded list would accept
 * zones this Node build has never heard of and reject new ones.
 */
export function isTimeZone(value: string): boolean {
  if (value.trim().length === 0) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}
