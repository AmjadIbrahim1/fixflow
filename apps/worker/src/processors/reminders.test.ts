import { describe, expect, it } from 'vitest';

import { createReminderProcessor, type ReminderStore } from './reminders.js';

import type { JobPayload } from '../queues.js';
import type { ReminderNotification, Transaction } from '@fixflow/db';

/**
 * The reminder handler (P8-T6), with a clock the test owns.
 *
 * The store is the seam: these tests assert *that the handler asks the right
 * question with the right instant*, not how the SQL answers it. The SQL has its
 * own integration test against real PostgreSQL, because a fake store can prove
 * the wiring and cannot prove the query.
 */

const NOW = new Date('2026-11-30T12:00:00.000Z');
const TENANT = '01a222a6-d2fd-71be-8e69-99492fb06c51';
const WORK_ORDER = '01a222b0-1111-7222-8333-444455556666';
const REQUEST = '01a222b0-aaaa-7bbb-8ccc-dddddeeeefff';

interface Recorded {
  calls: Array<{ kind: string; tenantId: string; id: string; now: Date }>;
}

function fakeStore(outcome: {
  workOrders?: ReminderNotification[];
  reminder?: ReminderNotification | null;
  closed?: ReminderNotification | null;
}): ReminderStore & Recorded {
  const calls: Recorded['calls'] = [];
  return {
    calls,
    async applyWorkOrderReminder(_tx, tenantId, workOrderId, now) {
      calls.push({ kind: 'work_order', tenantId, id: workOrderId, now });
      return outcome.workOrders ?? [];
    },
    async applyResolutionFollowUp(_tx, tenantId, requestId, now) {
      calls.push({ kind: 'request', tenantId, id: requestId, now });
      return { reminder: outcome.reminder ?? null, closed: outcome.closed ?? null };
    },
  };
}

function notification(overrides: Partial<ReminderNotification> = {}): ReminderNotification {
  return {
    id: '01a222b0-9999-7aaa-8bbb-ccccddddeeee',
    tenantId: TENANT,
    recipientMemberId: '01a222b0-7777-7888-8999-aaaabbbbcccc',
    type: 'work_order_reminder',
    requestId: REQUEST,
    ...overrides,
  };
}

const tx = {} as Transaction;

function run(
  processor: ReturnType<typeof createReminderProcessor>,
  payload: JobPayload<'reminders'>,
): Promise<void> {
  return processor.run({ payload, tx, jobId: 'job-1', attempt: 1 });
}

describe('createReminderProcessor', () => {
  it('evaluates a work order against the injected instant and publishes what it created', async () => {
    const store = fakeStore({ workOrders: [notification()] });
    const published: ReminderNotification[] = [];
    const processor = createReminderProcessor({
      store,
      now: () => NOW,
      onNotification: (row) => published.push(row),
    });

    await run(processor, { tenantId: TENANT, workOrderId: WORK_ORDER });

    expect(store.calls).toEqual([
      { kind: 'work_order', tenantId: TENANT, id: WORK_ORDER, now: NOW },
    ]);
    expect(published).toHaveLength(1);
    expect(published[0]?.type).toBe('work_order_reminder');
  });

  it('publishes nothing when the re-read says the work is no longer due', async () => {
    const store = fakeStore({ workOrders: [] });
    const published: ReminderNotification[] = [];
    const processor = createReminderProcessor({
      store,
      now: () => NOW,
      onNotification: (row) => published.push(row),
    });

    await run(processor, { tenantId: TENANT, workOrderId: WORK_ORDER });

    expect(store.calls).toHaveLength(1);
    expect(published).toEqual([]);
  });

  it('handles a request target and publishes both the nudge and the close', async () => {
    const reminder = notification({ type: 'request_resolution_reminder' });
    const closed = notification({ type: 'request_status_changed' });
    const store = fakeStore({ reminder, closed });
    const published: ReminderNotification[] = [];
    const processor = createReminderProcessor({
      store,
      now: () => NOW,
      onNotification: (row) => published.push(row),
    });

    await run(processor, { tenantId: TENANT, requestId: REQUEST });

    expect(store.calls).toEqual([{ kind: 'request', tenantId: TENANT, id: REQUEST, now: NOW }]);
    expect(published.map((row) => row.type)).toEqual([
      'request_resolution_reminder',
      'request_status_changed',
    ]);
  });

  it('treats a job that names no target as a no-op instead of crashing the loop', async () => {
    const store = fakeStore({});
    const messages: string[] = [];
    const processor = createReminderProcessor({
      store,
      now: () => NOW,
      log: (message) => messages.push(message),
    });

    // Bypasses the contract's refinement on purpose: an older deploy could have
    // written this payload, and the consumer must survive it.
    await run(processor, { tenantId: TENANT } as JobPayload<'reminders'>);

    expect(store.calls).toEqual([]);
    expect(messages).toContain('reminder job named no target');
  });
});
