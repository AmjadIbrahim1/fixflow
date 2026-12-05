import { describe, expect, it } from 'vitest';

import {
  NOTIFICATION_CHANNELS,
  NOTIFICATION_TYPES,
  isNotificationChannel,
  isNotificationType,
  notificationDedupeKey,
} from './notifications.js';

/**
 * The notification vocabulary (P8-T3).
 *
 * Four places have to agree on these strings — the table CHECK, the producers,
 * the email batcher, and the preferences screen — so the vocabulary is a shared
 * contract rather than four literals that happen to match today.
 */
describe('notification vocabulary', () => {
  it('lists every type once', () => {
    expect(new Set(NOTIFICATION_TYPES).size).toBe(NOTIFICATION_TYPES.length);
    expect(NOTIFICATION_TYPES).toContain('sla_breached');
    expect(NOTIFICATION_TYPES).toContain('preventive_blocked');
  });

  it('recognises a known type and refuses a typo', () => {
    expect(isNotificationType('request_created')).toBe(true);
    expect(isNotificationType('request_create')).toBe(false);
    expect(isNotificationType('')).toBe(false);
  });

  it('recognises the two delivery channels only', () => {
    expect(NOTIFICATION_CHANNELS).toEqual(['in_app', 'email']);
    expect(isNotificationChannel('in_app')).toBe(true);
    expect(isNotificationChannel('email')).toBe(true);
    expect(isNotificationChannel('sms')).toBe(false);
  });
});

describe('notificationDedupeKey', () => {
  it('builds the same key for a retried mutation', () => {
    const first = notificationDedupeKey({
      type: 'work_order_assigned',
      entityId: 'wo-123',
      version: 2,
    });
    const retried = notificationDedupeKey({
      type: 'work_order_assigned',
      entityId: 'wo-123',
      version: '2',
    });

    expect(first).toBe('work_order_assigned:wo-123:2');
    expect(retried).toBe(first);
  });

  it('slugging keeps a hostile entity id inside the column bound', () => {
    const key = notificationDedupeKey({
      type: 'sla_breached',
      entityId: `  ${'a'.repeat(120)}  `,
      version: 'v 1',
    });

    expect(key.startsWith('sla_breached:')).toBe(true);
    const entity = key.split(':')[1] ?? '';
    expect(entity).toHaveLength(64);
    expect(key.endsWith(':v-1')).toBe(true);
  });

  it('refuses a key with no entity or no version', () => {
    expect(() =>
      notificationDedupeKey({ type: 'sla_breached', entityId: '   ', version: 1 }),
    ).toThrow(/entity id/);
    expect(() =>
      notificationDedupeKey({ type: 'sla_breached', entityId: 'req-1', version: '' }),
    ).toThrow(/entity id/);
  });
});
