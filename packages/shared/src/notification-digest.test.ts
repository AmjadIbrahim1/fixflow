import { describe, expect, it } from 'vitest';

import { NOTIFICATION_DIGEST_WINDOW_MS, notificationDigestJobId } from './notification-digest.js';

/**
 * The digest window and id (shared since P8-T6).
 *
 * Two producers schedule the same digest — the API after a mutation, the worker
 * after an SLA escalation. If their ids disagreed by even one bucket, the same
 * request's notifications would arrive as two emails, which is the exact duplicate
 * edge Q76 forbids. These tests pin the id to the window.
 */
describe('notificationDigestJobId', () => {
  const tenantId = '01a222a6-d2fd-71be-8e69-99492fb06c51';
  const requestId = '01a222b0-aaaa-7bbb-8ccc-dddddeeeefff';

  it('maps every event inside one window to the same id', () => {
    const start = new Date('2026-11-30T12:00:00.000Z');
    const almostEnd = new Date(start.getTime() + NOTIFICATION_DIGEST_WINDOW_MS - 1);

    expect(notificationDigestJobId({ tenantId, requestId, at: start })).toBe(
      notificationDigestJobId({ tenantId, requestId, at: almostEnd }),
    );
  });

  it('moves to a new id once the window closes', () => {
    const start = new Date('2026-11-30T12:00:00.000Z');
    const next = new Date(start.getTime() + NOTIFICATION_DIGEST_WINDOW_MS);

    expect(notificationDigestJobId({ tenantId, requestId, at: start })).not.toBe(
      notificationDigestJobId({ tenantId, requestId, at: next }),
    );
  });

  it('never contains a colon, which BullMQ rejects in a custom id', () => {
    const id = notificationDigestJobId({ tenantId, requestId, at: new Date() });

    expect(id.startsWith('notify-')).toBe(true);
    expect(id).not.toContain(':');
  });
});
