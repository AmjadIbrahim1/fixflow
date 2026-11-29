import { emailIdempotencyKey } from '@fixflow/shared';

import type { EmailMessage, EmailQueue } from '../../../lib/email-queue.js';
import type { JobQueue } from '../../../lib/queue.js';

/**
 * The API's production email seam (P8-T2).
 *
 * The service hands over a template and its variables; this adapter derives the
 * idempotency key and enqueues one BullMQ job. It deliberately does **not**
 * render: the worker owns rendering because it owns delivery, and one renderer
 * cannot drift from the body that is actually sent.
 *
 * The key is `(event, recipient, entityId, version)`. BullMQ drops an `add` whose
 * id already exists; after the job leaves its retention window the consumer's
 * database claim is the second line of defence. Both are needed: BullMQ dedupes
 * concurrent producers, the claim survives a Redis flush.
 */
export interface QueuedEmailQueueOptions {
  queue: JobQueue;
  /** Sandbox mode (edgeCases Q100): accept the call, send nothing. */
  disabled?: boolean;
}

export function createQueuedEmailQueue(options: QueuedEmailQueueOptions): EmailQueue {
  const { queue, disabled = false } = options;

  return {
    async enqueue(message: EmailMessage): Promise<void> {
      if (disabled) return;

      const jobId = emailIdempotencyKey({
        event: message.template,
        recipient: message.to,
        entityId: message.entityId,
        version: message.version,
      });

      await queue.enqueue(
        'email',
        {
          tenantId: message.tenantId,
          to: message.to,
          template: message.template,
          locale: message.locale,
          data: message.data,
        },
        { jobId },
      );
    },
  };
}
