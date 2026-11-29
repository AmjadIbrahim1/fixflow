import { describe, expect, it, vi } from 'vitest';

import { createNotificationDigestProcessor } from './notifications.js';

import type { DigestStore } from './notifications.js';
import type { PendingNotification, Transaction } from '@fixflow/db';

/**
 * The notification digest (P8-T3, edge Q76).
 *
 * The processor's whole job is to turn "N pending rows" into "one email per
 * recipient, minus the channels people turned off". Each case below is a way that
 * goes wrong in a mail-heavy product: five emails for five status changes, an
 * email to somebody who opted out, or a row that stays pending forever because a
 * delivery failed.
 */
const tx = {} as Transaction;

function row(overrides: Partial<PendingNotification> = {}): PendingNotification {
  return {
    id: overrides.id ?? 'n-1',
    memberId: overrides.memberId ?? 'member-1',
    userId: overrides.userId ?? 'user-1',
    type: overrides.type ?? 'request_status_changed',
    email: overrides.email ?? 'resident@example.test',
    locale: overrides.locale ?? 'ar',
    emailInvalid: overrides.emailInvalid ?? false,
    requestCode: overrides.requestCode ?? 'REQ-000001',
    createdAt: overrides.createdAt ?? new Date('2026-11-30T09:00:00.000Z'),
  };
}

interface Harness {
  processor: ReturnType<typeof createNotificationDigestProcessor>;
  deliver: ReturnType<typeof vi.fn>;
  marked: string[][];
  logged: { message: string; detail?: Record<string, unknown> }[];
}

function harness(options: {
  pending: PendingNotification[];
  enabled?: (userId: string, types: readonly string[]) => Set<string>;
  deliverFails?: boolean;
}): Harness {
  const marked: string[][] = [];
  const logged: { message: string; detail?: Record<string, unknown> }[] = [];
  const stored = new Set(options.pending.map((entry) => entry.id));
  const deliver = vi.fn(async () => {
    if (options.deliverFails === true) throw new Error('smtp timeout');
  });

  const store = (_tx: Transaction): DigestStore => ({
    async pending() {
      // Mirrors the query: only rows that are still unsent.
      return options.pending.filter((entry) => stored.has(entry.id));
    },
    async emailEnabledFor(userId, types) {
      return options.enabled === undefined ? new Set(types) : options.enabled(userId, types);
    },
    async markMailed(_tenantId, ids) {
      marked.push([...ids]);
      for (const id of ids) stored.delete(id);
    },
  });

  return {
    processor: createNotificationDigestProcessor({
      deliver,
      store,
      log: (message, detail) => {
        logged.push({ message, ...(detail === undefined ? {} : { detail }) });
      },
    }),
    deliver,
    marked,
    logged,
  };
}

const payload = {
  tenantId: '0193f2a4-6f5e-7c3d-9a10-2b3c4d5e6f70',
  requestId: '0193f2a4-6f5e-7c3d-9a10-2b3c4d5e6f71',
};

describe('notification digest processor', () => {
  it('sends one email for five pending rows, and stamps all five', async () => {
    const pending = [
      row({ id: 'n-1', type: 'request_status_changed' }),
      row({ id: 'n-2', type: 'request_status_changed' }),
      row({ id: 'n-3', type: 'request_comment' }),
      row({ id: 'n-4', type: 'request_status_changed' }),
      row({ id: 'n-5', type: 'request_comment' }),
    ];
    const h = harness({ pending });

    await h.processor.run({ payload, tx, jobId: 'job-1', attempt: 1 });

    expect(h.deliver).toHaveBeenCalledTimes(1);
    const message = h.deliver.mock.calls[0]?.[0] as { count: number; types: string[] };
    expect(message.count).toBe(5);
    expect(message.types.sort()).toEqual(['request_comment', 'request_status_changed']);
    expect(h.marked.flat().sort()).toEqual(['n-1', 'n-2', 'n-3', 'n-4', 'n-5']);
  });

  it('sends one email per recipient, not one per row across people', async () => {
    const pending = [
      row({ id: 'a', userId: 'u-1', memberId: 'm-1', email: 'one@example.test' }),
      row({ id: 'b', userId: 'u-1', memberId: 'm-1', email: 'one@example.test' }),
      row({ id: 'c', userId: 'u-2', memberId: 'm-2', email: 'two@example.test' }),
    ];
    const h = harness({ pending });

    await h.processor.run({ payload, tx, jobId: 'job-2', attempt: 1 });

    expect(h.deliver).toHaveBeenCalledTimes(2);
    expect(h.deliver.mock.calls.map((call) => (call[0] as { to: string }).to).sort()).toEqual([
      'one@example.test',
      'two@example.test',
    ]);
  });

  it('drops only the opted-out type, keeping the rest of the batch', async () => {
    // Q76: turning email off for one event must not silence the others.
    const pending = [
      row({ id: 'n-1', type: 'request_comment' }),
      row({ id: 'n-2', type: 'sla_breached' }),
    ];
    const h = harness({
      pending,
      enabled: (_userId, types) => new Set(types.filter((type) => type !== 'request_comment')),
    });

    await h.processor.run({ payload, tx, jobId: 'job-3', attempt: 1 });

    expect(h.deliver).toHaveBeenCalledTimes(1);
    const message = h.deliver.mock.calls[0]?.[0] as { count: number; types: string[] };
    expect(message.types).toEqual(['sla_breached']);
    expect(message.count).toBe(1);
    // Both rows are stamped: the opted-out one was handled by being skipped.
    expect(h.marked.flat().sort()).toEqual(['n-1', 'n-2']);
  });

  it('sends nothing when every type in the batch is opted out, and still stamps', async () => {
    const h = harness({ pending: [row({ id: 'n-1' })], enabled: () => new Set() });

    await h.processor.run({ payload, tx, jobId: 'job-4', attempt: 1 });

    expect(h.deliver).not.toHaveBeenCalled();
    // Without the stamp these rows would be retried on every pass, forever.
    expect(h.marked.flat()).toEqual(['n-1']);
  });

  it('leaves rows pending when delivery fails, so the retry sends them', async () => {
    const h = harness({ pending: [row({ id: 'n-1' })], deliverFails: true });

    await expect(h.processor.run({ payload, tx, jobId: 'job-5', attempt: 1 })).rejects.toThrow(
      'smtp timeout',
    );
    expect(h.marked).toEqual([]);
  });

  it('skips a known-bad address without retrying it forever', async () => {
    const h = harness({ pending: [row({ id: 'n-1', emailInvalid: true })] });

    await h.processor.run({ payload, tx, jobId: 'job-6', attempt: 1 });

    expect(h.deliver).not.toHaveBeenCalled();
    expect(h.marked.flat()).toEqual(['n-1']);
    expect(h.logged.map((line) => line.message)).toContain(
      'notification digest skipped: address marked invalid',
    );
  });

  it('does nothing when there is nothing pending', async () => {
    const h = harness({ pending: [] });

    await h.processor.run({ payload, tx, jobId: 'job-7', attempt: 1 });

    expect(h.deliver).not.toHaveBeenCalled();
    expect(h.marked).toEqual([]);
  });

  it('derives the delivery job id from the batch id, so a retry cannot double-send', async () => {
    const pending = [row({ id: 'n-1', memberId: 'm-9' })];
    const h = harness({ pending });

    await h.processor.run({ payload, tx, jobId: 'job-8', attempt: 1 });

    expect((h.deliver.mock.calls[0]?.[0] as { jobId: string }).jobId).toBe('job-8-m-9');
  });
});
