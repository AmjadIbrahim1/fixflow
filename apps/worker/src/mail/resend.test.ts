import { describe, expect, it, vi } from 'vitest';

import { createResendMailDriver } from './resend.js';

import type { OutboundMail } from '@fixflow/shared';

/**
 * Resend delivery (P8-T2).
 *
 * The interesting behaviour is not "it posts JSON" but *which failures are worth
 * retrying*. A rejected address retried five times is a deliverability problem
 * for the sending domain, while a rate limit is exactly the case a backoff exists
 * for. Each case is pinned here with a stub `fetch`, so no network is involved.
 */

const mail: OutboundMail = {
  to: 'resident@example.test',
  subject: 'Hello',
  text: 'Plain body',
  html: '<p>Body</p>',
};

function response(status: number, body = ''): Response {
  return new Response(body, { status });
}

function driverWith(
  fetchImpl: typeof fetch,
  overrides: Partial<Parameters<typeof createResendMailDriver>[0]> = {},
) {
  return createResendMailDriver({
    apiKey: 're_test_key',
    from: 'FixFlow <no-reply@fixflow.test>',
    fetchImpl,
    ...overrides,
  });
}

describe('createResendMailDriver', () => {
  it('posts the message with the configured sender and bearer token', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(response(200));
    const driver = driverWith(fetchImpl as unknown as typeof fetch);

    await driver.send(mail);

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.resend.com/emails');
    expect((init.headers as Record<string, string>)['Authorization']).toBe('Bearer re_test_key');
    expect(JSON.parse(init.body as string)).toEqual({
      from: 'FixFlow <no-reply@fixflow.test>',
      to: ['resident@example.test'],
      subject: 'Hello',
      text: 'Plain body',
      html: '<p>Body</p>',
    });
  });

  it('classifies a rejected address as permanent', async () => {
    const driver = driverWith(
      vi
        .fn()
        .mockResolvedValue(response(422, '{"message":"invalid to"}')) as unknown as typeof fetch,
    );

    await expect(driver.send(mail)).rejects.toMatchObject({
      name: 'MailDeliveryError',
      permanent: true,
      recipientRejected: true,
    });
  });

  it('does not call a refused API key or sender domain a bad recipient', async () => {
    const driver = driverWith(
      vi
        .fn()
        .mockResolvedValue(
          response(403, '{"message":"domain not verified"}'),
        ) as unknown as typeof fetch,
    );

    await expect(driver.send(mail)).rejects.toMatchObject({
      name: 'MailDeliveryError',
      permanent: true,
      recipientRejected: false,
    });
  });

  it('classifies a rate limit as transient so the backoff applies', async () => {
    const driver = driverWith(
      vi.fn().mockResolvedValue(response(429, 'slow down')) as unknown as typeof fetch,
    );

    await expect(driver.send(mail)).rejects.toMatchObject({
      name: 'MailDeliveryError',
      permanent: false,
    });
  });

  it('classifies a server error as transient', async () => {
    const driver = driverWith(vi.fn().mockResolvedValue(response(503)) as unknown as typeof fetch);

    await expect(driver.send(mail)).rejects.toMatchObject({ permanent: false });
  });

  it('classifies an unreachable API as transient', async () => {
    const driver = driverWith(
      vi.fn().mockRejectedValue(new Error('getaddrinfo ENOTFOUND')) as unknown as typeof fetch,
    );

    await expect(driver.send(mail)).rejects.toMatchObject({
      message: 'getaddrinfo ENOTFOUND',
      permanent: false,
    });
  });
});
