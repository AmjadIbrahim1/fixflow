import { MailDeliveryError, type MailDriver, type OutboundMail } from '@fixflow/shared';
import { Resend } from 'resend';

/**
 * Resend delivery (P8-T2, SDK integration 2026-12-04).
 *
 * Production email goes through Resend rather than a self-managed SMTP relay:
 * deliverability, bounce reporting, and the reputation of the sending domain are
 * the parts of email that are not worth rebuilding.
 *
 * The official SDK is used rather than hand-rolled `fetch` calls. It owns the
 * endpoint, the headers, the JSON shape and the API's error taxonomy, so a
 * change on Resend's side is a dependency bump rather than a silent 400. What is
 * still ours — and what this file exists for — is the classification of a
 * failure: a rejected recipient must not be retried five times and blacklisted,
 * while a rate limit is exactly what a backoff is for.
 *
 * The client is injectable so a test can assert the payload and every branch
 * without a network call, which is what keeps `pnpm test` offline.
 */

/** The subset of the SDK this driver uses; the real client satisfies it. */
export interface ResendEmailsClient {
  emails: {
    send(payload: ResendPayload): Promise<ResendSendResponse>;
  };
}

interface ResendPayload {
  from: string;
  to: string[];
  subject: string;
  text: string;
  html: string;
}

interface ResendSendResponse {
  data: { id: string } | null;
  error: { message?: string; statusCode?: number | null; name?: string } | null;
}

export interface ResendMailDriverOptions {
  apiKey?: string;
  from: string;
  /** Tests pass a stub; production builds the real SDK client. */
  client?: ResendEmailsClient;
}

/**
 * RESEND error codes that will never succeed on retry.
 *
 * `statusCode` is `null` for a few of them, so the 4xx rule alone would call a
 * malformed request "transient" and retry it five times. Naming them keeps the
 * dead-letter sink for messages that deserve it.
 */
const PERMANENT_ERROR_NAMES = new Set([
  'validation_error',
  'invalid_parameter',
  'missing_required_field',
  'missing_api_key',
  'restricted_api_key',
  'invalid_api_key',
  'invalid_from_address',
  'invalid_access',
  'security_error',
]);

/**
 * Whether the API refused this message in a way that retrying cannot fix.
 *
 * 429 is a rate limit and 5xx is Resend's problem: both are retryable. Every
 * other 4xx rejects this message, but only 422 is Resend saying the *address*
 * is invalid; 401/403 are the API key or the sending domain, and blacklisting a
 * good recipient for those would silence it forever.
 */
function classifyResendFailure(error: { statusCode?: number | null; name?: string }): {
  permanent: boolean;
  recipientRejected: boolean;
} {
  const status = error.statusCode ?? null;

  if (status !== null && status >= 400 && status < 500 && status !== 429) {
    return { permanent: true, recipientRejected: status === 422 };
  }

  if (status === null && error.name !== undefined && PERMANENT_ERROR_NAMES.has(error.name)) {
    return { permanent: true, recipientRejected: false };
  }

  return { permanent: false, recipientRejected: false };
}

export function createResendMailDriver(options: ResendMailDriverOptions): MailDriver {
  const client: ResendEmailsClient =
    options.client ?? (new Resend(options.apiKey ?? '') as unknown as ResendEmailsClient);

  return {
    async send(mail: OutboundMail): Promise<void> {
      const body: ResendPayload = {
        from: options.from,
        to: [mail.to],
        subject: mail.subject,
        text: mail.text,
        html: mail.html,
      };

      let response: ResendSendResponse;
      try {
        response = await client.emails.send(body);
      } catch (error) {
        // The SDK throws only when the request never produced an API answer
        // (DNS, connection reset): transient by definition, the message was not
        // rejected — it was not seen.
        throw new MailDeliveryError(
          error instanceof Error ? error.message : 'Resend request failed',
          false,
        );
      }

      if (response.error === null) return;

      const classification = classifyResendFailure(response.error);
      throw new MailDeliveryError(
        `Resend rejected the message (${response.error.statusCode ?? response.error.name ?? 'unknown'}): ${(response.error.message ?? '').slice(0, 200)}`,
        classification.permanent,
        classification.recipientRejected,
      );
    },
  };
}
