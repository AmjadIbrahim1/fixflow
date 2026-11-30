import { describe, expect, it } from 'vitest';

import { QUEUE_NAMES, jobOptions, jobPayloads } from './jobs.js';

/**
 * The queue contract (P8-T1), tested where it is defined.
 *
 * The retry table lives here because the *producer* stamps a job's options — a
 * consumer-side table was exported, documented, and never read, so every job ran
 * with BullMQ's single default attempt. These tests pin the table to the queue list
 * so a new queue cannot be added without a policy, and so the numbers the code
 * comments quote are the numbers BullMQ will receive.
 */
describe('jobOptions', () => {
  it('has a policy for every declared queue and no others', () => {
    expect(Object.keys(jobOptions).sort()).toEqual([...QUEUE_NAMES].sort());
  });

  it('gives mail more attempts than any other queue', () => {
    const others = QUEUE_NAMES.filter((queue) => queue !== 'email').map(
      (queue) => jobOptions[queue].attempts,
    );

    expect(jobOptions.email.attempts).toBe(5);
    expect(Math.max(...others)).toBeLessThan(jobOptions.email.attempts);
  });

  it('never asks for a single attempt, which would disable retries', () => {
    for (const queue of QUEUE_NAMES) {
      expect(jobOptions[queue].attempts, queue).toBeGreaterThanOrEqual(2);
    }
  });

  it('backs off exponentially, and keeps failures longer than successes', () => {
    for (const queue of QUEUE_NAMES) {
      const policy = jobOptions[queue];

      expect(policy.backoff.type, queue).toBe('exponential');
      expect(policy.backoff.delay, queue).toBeGreaterThan(0);
      expect(policy.removeOnFail.age, queue).toBeGreaterThan(policy.removeOnComplete.age);
    }
  });

  it('declares a payload schema for every queue', () => {
    expect(Object.keys(jobPayloads).sort()).toEqual([...QUEUE_NAMES].sort());
  });

  it('refuses a reminder job that names neither a work order nor a request', () => {
    const tenantId = '01a222a6-d2fd-71be-8e69-99492fb06c51';

    expect(() => jobPayloads.reminders.parse({ tenantId })).toThrow(/workOrderId or a requestId/);
    expect(
      jobPayloads.reminders.parse({
        tenantId,
        workOrderId: '01a222b0-1111-7222-8333-444455556666',
      }),
    ).toMatchObject({ workOrderId: '01a222b0-1111-7222-8333-444455556666' });
  });
});
