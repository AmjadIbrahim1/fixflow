import { findEmailRecipient, markEmailInvalid } from '@fixflow/db';
import {
  isPermanentMailError,
  isRecipientRejectedMailError,
  renderEmail,
  type MailDriver,
} from '@fixflow/shared';

import { defineProcessor } from '../processor.js';

import type { LogFn } from '../logger.js';
import type { Transaction } from '@fixflow/db';

/**
 * Outbound email delivery (P8-T2).
 *
 * Rendering happens here, not in the API: the producer enqueues a template name
 * and its variables, and the process that actually sends the mail is the one
 * that decides what the mail says. One renderer, one body.
 *
 * The processor also owns suppression. Before every send it asks whether the
 * recipient has been flagged invalid (edgeCases Q72); after a *permanent*
 * delivery failure it sets that flag. A transient failure is rethrown so BullMQ's
 * backoff applies. A permanent one is swallowed on purpose: retrying a rejected
 * mailbox cannot succeed, and turning it into five attempts is how a sender earns
 * a reputation problem.
 *
 * The recipient store is injected so this logic can be tested without a database;
 * production passes a transaction-backed implementation.
 */
export interface EmailRecipients {
  isInvalid(email: string): Promise<boolean>;
  markInvalid(email: string): Promise<boolean>;
}

export type EmailRecipientStore = (tx: Transaction) => EmailRecipients;

export interface EmailProcessorOptions {
  mailer: MailDriver;
  /** Defaults to the real `users` table, read inside the job's transaction. */
  recipients?: EmailRecipientStore;
  log?: LogFn;
}

/** The production store: reads and writes `users` in the job's transaction. */
const databaseRecipients: EmailRecipientStore = (tx) => ({
  async isInvalid(email) {
    const recipient = await findEmailRecipient(tx, email);
    return recipient?.emailInvalid ?? false;
  },
  async markInvalid(email) {
    return markEmailInvalid(tx, email);
  },
});

export function createEmailProcessor(options: EmailProcessorOptions) {
  const recipients = options.recipients ?? databaseRecipients;
  const log = options.log ?? (() => undefined);

  return defineProcessor({
    queue: 'email',
    name: 'send',
    async handle({ payload, tx }) {
      const store = recipients(tx);

      if (await store.isInvalid(payload.to)) {
        log('email suppressed: address is marked invalid', { to: payload.to });
        return;
      }

      const rendered = renderEmail({
        template: payload.template,
        locale: payload.locale,
        data: payload.data,
      });

      try {
        await options.mailer.send({
          to: payload.to,
          subject: rendered.subject,
          text: rendered.text,
          html: rendered.html,
        });
      } catch (error) {
        if (!isPermanentMailError(error)) throw error;

        // Only a recipient rejection means the address is bad. A wrong API key or
        // a refused sending domain is equally permanent, but flipping the user's
        // `email_invalid` flag for it would suppress every future email to them.
        const invalidRecipient = isRecipientRejectedMailError(error);
        const marked = invalidRecipient ? await store.markInvalid(payload.to) : false;
        log(
          invalidRecipient
            ? 'permanent mail failure; address marked invalid'
            : 'permanent mail failure; address left untouched',
          {
            to: payload.to,
            marked,
            recipientRejected: invalidRecipient,
            error: error instanceof Error ? error.message : String(error),
          },
        );
      }
    },
  });
}
