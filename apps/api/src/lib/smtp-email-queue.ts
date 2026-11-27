import nodemailer, { type Transporter } from 'nodemailer';

import { renderEmail } from './email-templates.js';

import type { EmailMessage, EmailQueue } from './email-queue.js';

/**
 * SMTP delivery.
 *
 * Until the worker exists, the API sends auth email itself. That keeps the
 * registration flow genuinely end to end — an unverified account with an
 * undelivered link is a broken product, not a deferred feature — and the failure
 * surface is small enough to accept: a send that throws is turned into
 * `EMAIL_SEND_FAILED`, which the caller records, rather than a promise nobody
 * awaits.
 *
 * When the queue phase lands, this class moves behind the worker and the auth
 * service keeps calling the same `EmailQueue` port.
 */
export interface SmtpEmailQueueOptions {
  host: string;
  port: number;
  from: string;
  user?: string;
  password?: string;
  /** Never enable in production: mailpit accepts anything, real servers do not. */
  allowInsecureTls?: boolean;
}

export class SmtpEmailQueue implements EmailQueue {
  private readonly transporter: Transporter;
  private readonly from: string;

  constructor(options: SmtpEmailQueueOptions) {
    const hasCredentials = options.user !== undefined && options.password !== undefined;

    this.transporter = nodemailer.createTransport({
      host: options.host,
      port: options.port,
      secure: options.port === 465,
      ...(hasCredentials
        ? { auth: { user: options.user as string, pass: options.password as string } }
        : {}),
      ...(options.allowInsecureTls === true ? { tls: { rejectUnauthorized: false } } : {}),
    });
    this.from = options.from;
  }

  async enqueue(message: EmailMessage): Promise<void> {
    const rendered = renderEmail(message);

    await this.transporter.sendMail({
      from: this.from,
      to: message.to,
      subject: rendered.subject,
      text: rendered.text,
      html: rendered.html,
    });
  }

  close(): void {
    this.transporter.close();
  }
}
