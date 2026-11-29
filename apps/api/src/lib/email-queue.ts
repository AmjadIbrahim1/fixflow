import type { EmailTemplate, Locale } from '@fixflow/shared';

/**
 * The outbound email seam.
 *
 * Authentication must never wait on SMTP. An SMTP handshake that hangs for ten
 * seconds would turn registration into a ten-second API call, and a mail outage
 * would turn it into a failed one — even though the account was created
 * successfully. So the service hands a message to a queue and returns.
 *
 * Since P8-T2 the production implementation is `createQueuedEmailQueue`: it
 * validates the message, derives the idempotency key, and enqueues a BullMQ job.
 * The worker renders and delivers it. The in-memory implementation stays because
 * tests assert *what* was sent, not merely that something was.
 *
 * Email change is two messages, not one, because it is two audiences: the person
 * who owns the current address is asked to *allow* the change, and the person who
 * owns the new one is asked to *prove* they hold it. A single template would have
 * to say both things to both inboxes, and whichever side read it would be told
 * something that is not true of them.
 */

export type { EmailTemplate } from '@fixflow/shared';

export interface EmailMessage {
  /**
   * The tenant the message acts for, or `null` for auth mail. Registration
   * precedes any organization, so those messages cannot name one.
   */
  tenantId: string | null;
  to: string;
  template: EmailTemplate;
  locale: Locale;
  /** Template variables. Plain strings: nothing here is rendered in the API. */
  data: Record<string, string>;
  /** The row this message is about: token id, membership id, work-order id. */
  entityId: string;
  /** Distinguishes repeat events for the same entity. */
  version: string | number;
}

export interface EmailQueue {
  enqueue(message: EmailMessage): Promise<void>;
}

/**
 * Records messages instead of sending them. Used by tests, and by the API in
 * development when the worker is not running.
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
