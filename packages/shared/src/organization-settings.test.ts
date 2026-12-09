import { describe, expect, it } from 'vitest';

import {
  DEFAULT_ORGANIZATION_SETTINGS,
  MAX_OPEN_WORK_ORDERS_LIMIT,
  isTimeZone,
  isValidWorkOrderCap,
  mergeOrganizationSettings,
  readOrganizationSettings,
} from './organization-settings.js';

/**
 * The tenant settings model (P10-T3).
 *
 * The point of these cases is the *lenient* half: `organizations.settings` is a
 * jsonb column that more than one code path writes, so the reader has to turn a
 * malformed row into the documented defaults rather than into a thrown error or
 * a `NaN` cap that auto-assignment would then compare against.
 */
describe('readOrganizationSettings', () => {
  it('gives a tenant that has never been configured the documented defaults', () => {
    expect(readOrganizationSettings({})).toEqual({
      defaultLocale: 'ar',
      joinApprovalRequired: true,
      autoAssignWorkOrders: false,
      maxOpenWorkOrdersPerTechnician: 10,
    });
    expect(readOrganizationSettings(null)).toEqual(DEFAULT_ORGANIZATION_SETTINGS);
    expect(readOrganizationSettings('not an object')).toEqual(DEFAULT_ORGANIZATION_SETTINGS);
  });

  it('reads back what the settings screen wrote', () => {
    expect(
      readOrganizationSettings({
        defaultLocale: 'en',
        joinApprovalRequired: false,
        autoAssignWorkOrders: true,
        maxOpenWorkOrdersPerTechnician: 4,
      }),
    ).toEqual({
      defaultLocale: 'en',
      joinApprovalRequired: false,
      autoAssignWorkOrders: true,
      maxOpenWorkOrdersPerTechnician: 4,
    });
  });

  it('replaces only the malformed keys, keeping the valid ones', () => {
    // One bad value must not cost the tenant the settings it did configure, and
    // must not reach a query as `NaN`, `0`, or `'10'`.
    const settings = readOrganizationSettings({
      defaultLocale: 'fr',
      joinApprovalRequired: 'yes',
      autoAssignWorkOrders: true,
      maxOpenWorkOrdersPerTechnician: '10',
    });

    expect(settings.defaultLocale).toBe('ar');
    expect(settings.joinApprovalRequired).toBe(true);
    expect(settings.autoAssignWorkOrders).toBe(true);
    expect(settings.maxOpenWorkOrdersPerTechnician).toBe(10);
  });

  it('refuses a cap outside the documented range', () => {
    for (const cap of [0, -3, 2.5, MAX_OPEN_WORK_ORDERS_LIMIT + 1]) {
      expect(
        readOrganizationSettings({ maxOpenWorkOrdersPerTechnician: cap })
          .maxOpenWorkOrdersPerTechnician,
      ).toBe(DEFAULT_ORGANIZATION_SETTINGS.maxOpenWorkOrdersPerTechnician);
      expect(isValidWorkOrderCap(cap)).toBe(false);
    }

    expect(isValidWorkOrderCap(MAX_OPEN_WORK_ORDERS_LIMIT)).toBe(true);
    expect(isValidWorkOrderCap(1)).toBe(true);
  });
});

describe('mergeOrganizationSettings', () => {
  it('keeps every key the patch does not mention', () => {
    const merged = mergeOrganizationSettings(
      { autoAssignWorkOrders: true, maxOpenWorkOrdersPerTechnician: 6 },
      { joinApprovalRequired: false },
    );

    expect(merged).toEqual({
      defaultLocale: 'ar',
      joinApprovalRequired: false,
      // Untouched settings survive a patch that only changed another one.
      autoAssignWorkOrders: true,
      maxOpenWorkOrdersPerTechnician: 6,
    });
  });

  it('preserves an unknown key instead of deleting it on the next save', () => {
    // The stored column may carry keys this build does not know (a newer
    // deployment's, or the sandbox lifecycle marker). A patch must not erase one.
    const merged = mergeOrganizationSettings({ workingHours: '08:00-17:00' }, {});

    expect(merged).toEqual({
      ...DEFAULT_ORGANIZATION_SETTINGS,
      workingHours: '08:00-17:00',
    });
  });
});

describe('isTimeZone', () => {
  it('accepts the zone the product ships with and the ones an operator will type', () => {
    for (const zone of ['Africa/Cairo', 'UTC', 'Europe/London', 'Asia/Riyadh']) {
      expect(isTimeZone(zone)).toBe(true);
    }
  });

  it('refuses anything the runtime cannot format in', () => {
    for (const zone of ['', '   ', 'Cairo', 'Africa/Nowhere', 'GMT+3']) {
      expect(isTimeZone(zone)).toBe(false);
    }
  });
});
