import { describe, expect, it, vi } from 'vitest';

import { createMailDriver } from './index.js';

import type { OutboundMail } from '@fixflow/shared';

/**
 * Transport selection (P8-T2).
 *
 * The driver is chosen once at startup, so a misconfiguration must be a startup
 * failure. A worker that accepted every job and failed every one of them five
 * times would look healthy in the queue and send nothing at all.
 */

/** A Resend client stub; `createMailDriver` must never build the real one here. */
function resendClient() {
  const send = vi.fn().mockResolvedValue({ data: { id: 'em_1' }, error: null });
  return { client: { emails: { send } }, send };
}

const mail: OutboundMail = {
  to: 'resident@example.test',
  subject: 'Your request was updated',
  text: 'Body',
  html: '<p>Body</p>',
};

describe('createMailDriver', () => {
  it('refuses to start with resend and no key', () => {
    expect(() =>
      createMailDriver({
        driver: 'resend',
        from: 'FixFlow <no-reply@fixflow.test>',
        smtp: { host: '127.0.0.1', port: 1025 },
      }),
    ).toThrow(/RESEND_API_KEY/);
  });

  it('builds an SMTP driver that can be closed', async () => {
    const driver = createMailDriver({
      driver: 'smtp',
      from: 'FixFlow <no-reply@fixflow.test>',
      smtp: { host: '127.0.0.1', port: 1025 },
    });

    // Constructing the transport must not connect; nothing is sent here.
    expect(typeof driver.send).toBe('function');
    await expect(Promise.resolve(driver.close?.())).resolves.toBeUndefined();
  });

  it('builds a resend driver when a key is configured', async () => {
    const driver = createMailDriver({
      driver: 'resend',
      from: 'FixFlow <no-reply@fixflow.test>',
      smtp: { host: '127.0.0.1', port: 1025 },
      resendApiKey: 're_test_key',
    });

    expect(typeof driver.send).toBe('function');
    // The HTTP driver holds no pool; `close` is deliberately absent.
    expect(driver.close).toBeUndefined();
  });
});

describe('development redirect', () => {
  it('sends every message to DEV_TEST_EMAIL with a [DEV] subject', async () => {
    const { client, send } = resendClient();
    const driver = createMailDriver({
      driver: 'resend',
      from: 'FixFlow Dev <onboarding@resend.dev>',
      smtp: { host: '127.0.0.1', port: 1025 },
      resendClient: client as never,
      environment: 'development',
      devTestEmail: 'dev@example.test',
    });

    await driver.send(mail);

    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: ['dev@example.test'],
        subject: '[DEV] Your request was updated',
      }),
    );
  });

  it('does not prefix twice when the subject already carries it', async () => {
    const { client, send } = resendClient();
    const driver = createMailDriver({
      driver: 'resend',
      from: 'FixFlow Dev <onboarding@resend.dev>',
      smtp: { host: '127.0.0.1', port: 1025 },
      resendClient: client as never,
      environment: 'test',
      devTestEmail: 'dev@example.test',
    });

    await driver.send({ ...mail, subject: '[DEV] Already marked' });

    expect(send.mock.calls[0]?.[0]).toMatchObject({ subject: '[DEV] Already marked' });
  });

  it('never redirects in production, even with an address configured', async () => {
    const { client, send } = resendClient();
    const driver = createMailDriver({
      driver: 'resend',
      from: 'FixFlow <no-reply@fixflow.test>',
      smtp: { host: '127.0.0.1', port: 1025 },
      resendClient: client as never,
      environment: 'production',
      devTestEmail: 'dev@example.test',
    });

    await driver.send(mail);

    expect(send.mock.calls[0]?.[0]).toMatchObject({
      to: ['resident@example.test'],
      subject: 'Your request was updated',
    });
  });

  it('treats an unknown environment as production rather than redirecting', async () => {
    const { client, send } = resendClient();
    const driver = createMailDriver({
      driver: 'resend',
      from: 'FixFlow <no-reply@fixflow.test>',
      smtp: { host: '127.0.0.1', port: 1025 },
      resendClient: client as never,
      devTestEmail: 'dev@example.test',
    });

    await driver.send(mail);

    expect(send.mock.calls[0]?.[0]).toMatchObject({ to: ['resident@example.test'] });
  });
});
