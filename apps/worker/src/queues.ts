import type { QueueName } from '@fixflow/contracts';
import type { JobsOptions } from 'bullmq';

/**
 * Queue operation policy (P8-T1).
 *
 * The *contract* — queue names and payload shapes — lives in
 * `@fixflow/contracts`, because the API enqueues and the worker consumes and both
 * have to mean the same thing. What lives here is what only the consumer cares
 * about: how many attempts each queue deserves and how long its history is kept.
 */
export {
  DEAD_LETTER_QUEUE,
  QUEUE_NAMES,
  isQueueName,
  jobPayloads,
  parseJobPayload,
} from '@fixflow/contracts';
export type { JobPayload, QueueName } from '@fixflow/contracts';

/**
 * Retry policy, per queue.
 *
 * The default is three attempts with exponential backoff, which covers the
 * transient class of failure — a connection reset, an SMTP timeout. Queues whose
 * failure is worth insisting on get more attempts; queues whose work is expensive
 * per attempt get fewer.
 *
 * `removeOnComplete` keeps a short window of finished jobs: enough to answer "did
 * the email go out", not enough to grow Redis without bound. Failed jobs are kept
 * longer, because a failure nobody looked at is still a bug.
 */
const DEFAULT_JOB_OPTIONS: JobsOptions = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 5_000 },
  removeOnComplete: { age: 3_600, count: 1_000 },
  removeOnFail: { age: 86_400, count: 5_000 },
};

export const jobOptions: Record<QueueName, JobsOptions> = {
  // Mail is the one thing users notice immediately: worth more attempts.
  email: { ...DEFAULT_JOB_OPTIONS, attempts: 5, backoff: { type: 'exponential', delay: 10_000 } },
  notifications: { ...DEFAULT_JOB_OPTIONS },
  sla: { ...DEFAULT_JOB_OPTIONS, attempts: 2 },
  reminders: { ...DEFAULT_JOB_OPTIONS, attempts: 2 },
  cleanup: { ...DEFAULT_JOB_OPTIONS, attempts: 2 },
  exports: { ...DEFAULT_JOB_OPTIONS, attempts: 2 },
  attachments: { ...DEFAULT_JOB_OPTIONS, attempts: 4 },
};
