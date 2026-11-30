import { MailDeliveryError, type MailDriver, type OutboundMail } from '@fixflow/shared';

/**
 * Resend delivery (P8-T2).
 *
 * Production email goes through Resend rather than a self-managed SMTP relay:
 * deliverability, bounce reporting, and the reputation of the sending domain are
 * the parts of email that are not worth rebuilding.
 *
 * `fetch` is injected so a test can assert the request body and the error
 * classification without a network. Node 22 provides the global implementation.
 */
export interface ResendMailDriverOptions {
  apiKey: string;
  from: string;
  /** Overridden in tests; the real endpoint is the default. */
  endpoint?: string;
  fetchImpl?: typeof fetch;
}

interface ResendPayload {
  from: string;
  to: string[];
  subject: string;
  text: string;
  html: string;
}

export function createResendMailDriver(options: ResendMailDriverOptions): MailDriver {
  const endpoint = options.endpoint ?? 'https://api.resend.com/emails';
  const fetchImpl = options.fetchImpl ?? fetch;

  return {
    async send(mail: OutboundMail): Promise<void> {
      const body: ResendPayload = {
        from: options.from,
        to: [mail.to],
        subject: mail.subject,
        text: mail.text,
        html: mail.html,
      };

      let response: Response;
      try {
        response = await fetchImpl(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${options.apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
        });
      } catch (error) {
        // A network failure is transient: the API was not reached at all.
        throw new MailDeliveryError(
          error instanceof Error ? error.message : 'Resend request failed',
          false,
        );
      }

      if (response.ok) return;

      const detail = await response.text().catch(() => '');
      // 429 is a rate limit and 5xx is Resend's problem: both are retryable.
      // Every other 4xx rejects this message, but only 422 is Resend saying the
      // *address* is invalid; 401/403 are the API key or the sending domain, and
      // blacklisting a good recipient for those would silence it forever.
      const permanent = response.status >= 400 && response.status < 500 && response.status !== 429;
      const recipientRejected = response.status === 422;

      throw new MailDeliveryError(
        `Resend rejected the message (${response.status}): ${detail.slice(0, 200)}`,
        permanent,
        recipientRejected,
      );
    },
  };
}
