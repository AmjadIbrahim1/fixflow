import { renderEmail } from '@fixflow/shared';
import { describe, expect, it, vi } from 'vitest';

import { createQueuedEmailQueue } from './queued-email-queue.js';

import type { EmailMessage } from '../../../lib/email-queue.js';
import type { JobQueue } from '../../../lib/queue.js';

/**
 * The API half of P8-T2.
 *
 * The producer's whole job is to turn a message into a job whose id is stable
 * enough to deduplicate. Rendering is asserted here too because the verify
 * command for this task names it, but the catalogue itself lives in `shared` and
 * is tested there against every template.
 */

function message(overrides: Partial<EmailMessage> = {}): EmailMessage {
  return {
    tenantId: null,
    to: 'resident@example.test',
    template: 'verify-email',
    locale: 'ar',
    entityId: 'token-1',
    version: 1,
    data: { verifyUrl: 'https://app.fixflow.test/verify-email?token=abc' },
    ...overrides,
  };
}

function fakeQueue(): { queue: JobQueue; enqueue: ReturnType<typeof vi.fn> } {
  const enqueue = vi.fn().mockResolvedValue('job-1');
  return {
    queue: { enqueue, close: vi.fn().mockResolvedValue(undefined) } as unknown as JobQueue,
    enqueue,
  };
}

describe('createQueuedEmailQueue', () => {
  it('enqueues the validated payload and lets auth mail carry no tenant', async () => {
    const { queue, enqueue } = fakeQueue();
    const emailQueue = createQueuedEmailQueue({ queue });

    await emailQueue.enqueue(message());

    expect(enqueue).toHaveBeenCalledTimes(1);
    const [queueName, payload, options] = enqueue.mock.calls[0] as [
      string,
      Record<string, unknown>,
      { jobId: string },
    ];

    expect(queueName).toBe('email');
    expect(payload).toMatchObject({
      tenantId: null,
      to: 'resident@example.test',
      template: 'verify-email',
      locale: 'ar',
    });
    expect(options.jobId.startsWith('email_')).toBe(true);
  });

  it('derives the same job id for the same message and a new one for a new recipient', async () => {
    const { queue, enqueue } = fakeQueue();
    const emailQueue = createQueuedEmailQueue({ queue });

    await emailQueue.enqueue(message());
    await emailQueue.enqueue(message());
    await emailQueue.enqueue(message({ to: 'other@example.test' }));

    const ids = enqueue.mock.calls.map((call) => (call[2] as { jobId: string }).jobId);
    expect(ids[0]).toBe(ids[1]);
    expect(ids[2]).not.toBe(ids[0]);
  });

  it('renders Arabic and English with the matching direction and copy', () => {
    const arabic = renderEmail({
      template: 'work-order-assigned',
      locale: 'ar',
      data: { actionUrl: 'https://app.fixflow.test/wo/1' },
    });
    const english = renderEmail({
      template: 'work-order-assigned',
      locale: 'en',
      data: { actionUrl: 'https://app.fixflow.test/wo/1' },
    });

    expect(arabic.html).toContain('dir="rtl"');
    expect(english.html).toContain('dir="ltr"');
    expect(arabic.subject).not.toBe(english.subject);
  });

  it('accepts the call and sends nothing in demo mode', async () => {
    const { queue, enqueue } = fakeQueue();
    const emailQueue = createQueuedEmailQueue({ queue, disabled: true });

    await emailQueue.enqueue(message());

    expect(enqueue).not.toHaveBeenCalled();
  });
});
