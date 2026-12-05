import { describe, expect, it, vi } from 'vitest';

import { createResendMailDriver, type ResendEmailsClient } from './resend.js';

import type { MailDeliveryError, OutboundMail } from '@fixflow/shared';

/**
 * Resend delivery through the official SDK (P8-T2; SDK integration 2026-12-04).
 *
 * The interesting behaviour is not "the SDK was called" but *which failures are
 * worth retrying*. A rejected address retried five times is a deliverability
 * problem for the sending domain, while a rate limit is exactly the case a
 * backoff exists for. Each case is pinned here with a stub client, so no network
 * call is possible — the SDK is never even constructed.
 */

const mail: OutboundMail = {
  to: 'resident@example.test',
  subject: 'Hello',
  text: 'Plain body',
  html: '<p>Body</p>',
};

/** A client whose `send` answers exactly what the case needs. */
function clientReturning(
  answer: Awaited<ReturnType<ResendEmailsClient['emails']['send']>>,
): ResendEmailsClient & { send: ReturnType<typeof vi.fn> } {
  const send = vi.fn().mockResolvedValue(answer);
  return { emails: { send } } as unknown as ResendEmailsClient & {
    send: ReturnType<typeof vi.fn>;
  };
}

function driverWith(client: ResendEmailsClient) {
  return createResendMailDriver({
    from: 'FixFlow <no-reply@fixflow.test>',
    client,
  });
}

function failure(statusCode: number | null, name = 'application_error', message = 'nope') {
  return { data: null, error: { statusCode, name, message } };
}

describe('createResendMailDriver', () => {
  it('sends the message through the SDK with the configured sender', async () => {
    const client = clientReturning({ data: { id: 'em_123' }, error: null });

    await driverWith(client).send(mail);

    expect(client.emails.send).toHaveBeenCalledTimes(1);
    expect(client.emails.send).toHaveBeenCalledWith({
      from: 'FixFlow <no-reply@fixflow.test>',
      to: ['resident@example.test'],
      subject: 'Hello',
      text: 'Plain body',
      html: '<p>Body</p>',
    });
  });

  it('classifies a rejected address as permanent', async () => {
    const client = clientReturning(failure(422, 'validation_error', '{"message":"invalid to"}'));

    await expect(driverWith(client).send(mail)).rejects.toMatchObject({
      name: 'MailDeliveryError',
      permanent: true,
      recipientRejected: true,
    } satisfies Partial<MailDeliveryError>);
  });

  it('does not call a refused API key or sender domain a bad recipient', async () => {
    const client = clientReturning(failure(403, 'invalid_api_key', 'domain not verified'));

    await expect(driverWith(client).send(mail)).rejects.toMatchObject({
      name: 'MailDeliveryError',
      permanent: true,
      recipientRejected: false,
    });
  });

  it('classifies a rate limit as transient so the backoff applies', async () => {
    const client = clientReturning(failure(429, 'rate_limit_exceeded', 'slow down'));

    await expect(driverWith(client).send(mail)).rejects.toMatchObject({
      name: 'MailDeliveryError',
      permanent: false,
    });
  });

  it('classifies a server error as transient', async () => {
    const client = clientReturning(failure(503, 'internal_server_error'));

    await expect(driverWith(client).send(mail)).rejects.toMatchObject({ permanent: false });
  });

  it('treats a null status code with a validation error name as permanent', async () => {
    // The SDK reports a malformed payload with `statusCode: null`. Retrying it
    // five times would fill the dead-letter queue with a bug, not an outage.
    const client = clientReturning(failure(null, 'validation_error', 'missing field'));

    await expect(driverWith(client).send(mail)).rejects.toMatchObject({
      permanent: true,
      recipientRejected: false,
    });
  });

  it('classifies an unreachable API as transient', async () => {
    const client: ResendEmailsClient = {
      emails: { send: vi.fn().mockRejectedValue(new Error('getaddrinfo ENOTFOUND')) },
    };

    await expect(driverWith(client).send(mail)).rejects.toMatchObject({
      message: 'getaddrinfo ENOTFOUND',
      permanent: false,
    });
  });
});
