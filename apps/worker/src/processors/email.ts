import { defineProcessor } from '../processor.js';

import type { JobPayload } from '../queues.js';

/**
 * Outbound email delivery (P8-T1).
 *
 * The transport is injected rather than imported so that this processor has no
 * opinion about SMTP, and so a test can assert what would have been sent without
 * a mail server. The API renders the message (it owns the templates and the
 * locale negotiation) and enqueues the finished parts; the worker only delivers.
 *
 * Delivery happens **after** the claim, inside the tenant transaction. The
 * order matters for the failure worth thinking about: if SMTP accepts the message
 * and the commit then fails, the job is retried and the mail is sent twice. The
 * alternative — commit first, deliver after — loses mail on a crash instead.
 * Duplicate mail is the failure this system chooses, and the claim keeps the
 * window as narrow as the database allows.
 */
export interface Mailer {
  send(message: {
    to: string;
    template: JobPayload<'email'>['template'];
    locale: JobPayload<'email'>['locale'];
    data: Record<string, string>;
  }): Promise<void>;
}

export function createEmailProcessor(mailer: Mailer) {
  return defineProcessor({
    queue: 'email',
    name: 'send',
    async handle({ payload }) {
      await mailer.send({
        to: payload.to,
        template: payload.template,
        locale: payload.locale,
        data: payload.data,
      });
    },
  });
}
