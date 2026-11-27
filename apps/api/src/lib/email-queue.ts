import type { Locale } from '@fixflow/shared';

/**
 * The outbound email seam.
 *
 * Authentication must never wait on SMTP. An SMTP handshake that hangs for ten
 * seconds would turn registration into a ten-second API call, and a mail outage
 * would turn it into a failed one — even though the account was created
 * successfully. So the service hands a message to a queue and returns.
 *
 * BullMQ-backed delivery arrives with the worker phase; until then the in-memory
 * implementation is injected. Keeping the port narrow (one method) means that
 * swap touches wiring only.
 */
/**
 * Email change is two messages, not one, because it is two audiences: the
 * person who owns the current address is asked to *allow* the change, and the
 * person who owns the new one is asked to *prove* they hold it. A single
 * template would have to say both things to both inboxes, and whichever side
 * read it would be told something that is not true of them.
 */
export type EmailTemplate =
  | 'verify-email'
  | 'password-reset'
  | 'email-change-old'
  | 'email-change-new'
  /** To the tenant's managers: someone asked to join. */
  | 'join-request'
  /** To the requester after a manager decided. */
  | 'join-approved'
  | 'join-rejected';

export interface EmailMessage {
  to: string;
  template: EmailTemplate;
  locale: Locale;
  /** Template variables. Plain strings: nothing here is rendered yet. */
  data: Record<string, string>;
}

export interface EmailQueue {
  enqueue(message: EmailMessage): Promise<void>;
}

/**
 * Records messages instead of sending them. Used by tests, and by the API in
 * development before the worker exists.
 */
export class InMemoryEmailQueue implements EmailQueue {
  readonly sent: EmailMessage[] = [];

  /** When set, `enqueue` rejects — an SMTP outage without leaving the process. */
  failWith: Error | null = null;

  async enqueue(message: EmailMessage): Promise<void> {
    if (this.failWith !== null) throw this.failWith;
    this.sent.push(message);
  }

  /** Messages for one template, newest last. */
  ofTemplate(template: EmailTemplate): EmailMessage[] {
    return this.sent.filter((message) => message.template === template);
  }
}
