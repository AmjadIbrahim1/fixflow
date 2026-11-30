import { MailDeliveryError } from '@fixflow/shared';
import { describe, expect, it, vi } from 'vitest';

import { createEmailProcessor } from './email.js';

import type { JobPayload } from '../queues.js';
import type { EmailRecipients } from './email.js';
import type { Transaction } from '@fixflow/db';
import type { MailDriver } from '@fixflow/shared';

/**
 * Email delivery (P8-T2).
 *
 * Two decisions live in this processor and nowhere else: whether this recipient
 * may be written to at all, and what a failed send means. Both are asserted here
 * against the real processor with only the transport and the recipient store
 * replaced — the template catalogue and the bounce classification are covered by
 * their own unit tests, and the queue contract by `processor.test.ts`.
 */

const tx = {} as Transaction;

const payload = (overrides: Partial<JobPayload<'email'>> = {}): JobPayload<'email'> => ({
  tenantId: null,
  to: 'resident@example.test',
  template: 'verify-email',
  locale: 'ar',
  data: { verifyUrl: 'https://app.fixflow.test/verify-email?token=abc' },
  ...overrides,
});

interface Harness {
  processor: ReturnType<typeof createEmailProcessor>;
  send: ReturnType<typeof vi.fn>;
  markInvalid: ReturnType<typeof vi.fn>;
  logged: { message: string; detail?: Record<string, unknown> }[];
}

/**
 * A recipient store backed by a `Set`, which is enough to prove the two
 * properties that matter: a flagged address is refused before the transport, and
 * a hard bounce flags it.
 */
function harness(options: { invalid?: string[]; markable?: boolean } = {}): Harness {
  const invalid = new Set(options.invalid ?? []);
  const send = vi.fn().mockResolvedValue(undefined);
  const markInvalid = vi.fn(async (email: string) => {
    if (options.markable === false) return false;
    const wasValid = !invalid.has(email);
    invalid.add(email);
    return wasValid;
  });

  const recipients: EmailRecipients = {
    isInvalid: async (email) => invalid.has(email),
    markInvalid,
  };

  const logged: { message: string; detail?: Record<string, unknown> }[] = [];

  return {
    processor: createEmailProcessor({
      mailer: { send } as unknown as MailDriver,
      recipients: () => recipients,
      log: (message, detail) => {
        logged.push({ message, ...(detail === undefined ? {} : { detail }) });
      },
    }),
    send,
    markInvalid,
    logged,
  };
}

describe('email processor', () => {
  it("sends the recipient's own language and direction", async () => {
    const { processor, send } = harness();

    await processor.run({ payload: payload(), tx, jobId: 'job-1', attempt: 1 });

    expect(send).toHaveBeenCalledTimes(1);
    const mail = send.mock.calls[0]?.[0] as {
      to: string;
      subject: string;
      html: string;
      text: string;
    };

    expect(mail.to).toBe('resident@example.test');
    expect(mail.html).toContain('dir="rtl"');
    expect(mail.subject).toContain('تأكيد');
    expect(mail.text).toContain('https://app.fixflow.test/verify-email?token=abc');
  });

  it('sends nothing to an address already marked invalid', async () => {
    const { processor, send, markInvalid } = harness({ invalid: ['resident@example.test'] });

    await processor.run({ payload: payload(), tx, jobId: 'job-2', attempt: 1 });

    expect(send).not.toHaveBeenCalled();
    expect(markInvalid).not.toHaveBeenCalled();
  });

  it('flags a hard bounce and suppresses every later send to that address', async () => {
    const { processor, send, markInvalid, logged } = harness();
    send.mockRejectedValueOnce(new MailDeliveryError('550 5.1.1 mailbox unavailable', true, true));

    // The first attempt fails permanently. It is swallowed on purpose: retrying a
    // rejected mailbox cannot succeed, and five attempts is how a sender earns a
    // reputation problem.
    await expect(
      processor.run({ payload: payload(), tx, jobId: 'job-3', attempt: 1 }),
    ).resolves.toBeUndefined();

    expect(markInvalid).toHaveBeenCalledWith('resident@example.test');
    expect(logged.map((line) => line.message)).toContain(
      'permanent mail failure; address marked invalid',
    );

    // The next message to the same address is refused before the transport.
    send.mockClear();
    await processor.run({ payload: payload(), tx, jobId: 'job-4', attempt: 1 });

    expect(send).not.toHaveBeenCalled();
    expect(logged.map((line) => line.message)).toContain(
      'email suppressed: address is marked invalid',
    );
  });

  it('rethrows a transient failure so BullMQ can retry it', async () => {
    const { processor, send, markInvalid } = harness();
    send.mockRejectedValueOnce(new MailDeliveryError('connection reset', false));

    await expect(
      processor.run({ payload: payload(), tx, jobId: 'job-5', attempt: 1 }),
    ).rejects.toThrow('connection reset');

    // A transient failure is not evidence about the address.
    expect(markInvalid).not.toHaveBeenCalled();
  });

  it('completes a hard bounce for an address that belongs to no user', async () => {
    // An invitation may be sent to somebody who has not registered. There is no
    // row to flip, so the send is logged and the job is done rather than retried.
    const { processor, send, markInvalid, logged } = harness({ markable: false });
    send.mockRejectedValueOnce(new MailDeliveryError('550 unknown recipient', true, true));

    await expect(
      processor.run({ payload: payload(), tx, jobId: 'job-6', attempt: 1 }),
    ).resolves.toBeUndefined();

    expect(markInvalid).toHaveBeenCalledTimes(1);
    // Logged as "nothing was flagged", which is the honest record for a stranger.
    expect(logged.some((line) => line.detail?.['marked'] === false)).toBe(true);
  });

  it('does not blacklist a valid address when the sender or API key is refused', async () => {
    const { processor, send, markInvalid, logged } = harness();
    // 401 from Resend / a wrong sender domain: permanent for this attempt, but the
    // recipient's mailbox is fine and every later message must still try.
    send.mockRejectedValueOnce(new MailDeliveryError('Resend rejected (401)', true, false));

    await expect(
      processor.run({ payload: payload(), tx, jobId: 'job-8', attempt: 1 }),
    ).resolves.toBeUndefined();

    expect(markInvalid).not.toHaveBeenCalled();
    expect(logged.map((line) => line.message)).toContain(
      'permanent mail failure; address left untouched',
    );
  });

  it('fails before the transport when a template variable is missing', async () => {
    const { processor, send } = harness();

    await expect(
      processor.run({
        payload: payload({ data: {} }),
        tx,
        jobId: 'job-7',
        attempt: 1,
      }),
    ).rejects.toThrow('requires data.verifyUrl');

    expect(send).not.toHaveBeenCalled();
  });
});
