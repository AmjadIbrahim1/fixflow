import { MailDeliveryError, type MailDriver, type OutboundMail } from '@fixflow/shared';
import nodemailer, { type Transporter } from 'nodemailer';

/**
 * SMTP delivery (P8-T2).
 *
 * Mailpit in development and any relay in production speak the same protocol, so
 * this is the driver that runs everywhere the Resend API is not configured.
 *
 * The only interesting decision is failure classification. An SMTP 5xx is a
 * permanent rejection of the message or the recipient — retrying it cannot help,
 * and repeating it is how a sender gets rate-limited or blocklisted. A 4xx, a
 * timeout, or a dropped connection is transient and belongs to BullMQ's retry
 * policy.
 */
export interface SmtpMailDriverOptions {
  host: string;
  port: number;
  from: string;
  user?: string;
  password?: string;
  /** Never enable in production: Mailpit accepts anything, real servers do not. */
  allowInsecureTls?: boolean;
}

export function createSmtpMailDriver(options: SmtpMailDriverOptions): MailDriver {
  const hasCredentials = options.user !== undefined && options.password !== undefined;

  const transporter: Transporter = nodemailer.createTransport({
    host: options.host,
    port: options.port,
    secure: options.port === 465,
    ...(hasCredentials
      ? { auth: { user: options.user as string, pass: options.password as string } }
      : {}),
    ...(options.allowInsecureTls === true ? { tls: { rejectUnauthorized: false } } : {}),
  });

  return {
    async send(mail: OutboundMail): Promise<void> {
      try {
        await transporter.sendMail({
          from: options.from,
          to: mail.to,
          subject: mail.subject,
          text: mail.text,
          html: mail.html,
        });
      } catch (error) {
        throw classify(error);
      }
    },

    close(): void {
      transporter.close();
    },
  };
}

function classify(error: unknown): MailDeliveryError {
  const responseCode =
    typeof error === 'object' && error !== null
      ? (error as { responseCode?: unknown }).responseCode
      : undefined;
  const code =
    typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;

  const permanent =
    (typeof responseCode === 'number' && responseCode >= 500) || code === 'EENVELOPE';

  // `550 5.1.1 User unknown` is about the mailbox; `550 relay denied` and a broken
  // API key are permanent for this attempt but must not blacklist the address.
  const response = (error as { response?: unknown } | null)?.response;
  const recipientRejected =
    code === 'EENVELOPE' || (typeof response === 'string' && /\b5\.1\.\d\b/.test(response));

  const message = error instanceof Error ? error.message : String(error);
  return new MailDeliveryError(message, permanent, recipientRejected);
}
