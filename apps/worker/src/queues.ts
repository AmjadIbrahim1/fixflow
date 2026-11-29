/**
 * Queue operation policy (P8-T1).
 *
 * The *contract* — queue names, payload shapes, and the retry/retention table —
 * lives in `@fixflow/contracts`, because the API enqueues and the worker consumes
 * and both have to mean the same thing. It moved there when this file's `jobOptions`
 * turned out to be exported and never applied: BullMQ reads `attempts` from the job
 * the producer adds, so a consumer-side table was documentation, not policy.
 */
export {
  DEAD_LETTER_QUEUE,
  QUEUE_NAMES,
  isQueueName,
  jobOptions,
  jobPayloads,
  parseJobPayload,
} from '@fixflow/contracts';
export type { JobPayload, QueueJobOptions, QueueName } from '@fixflow/contracts';
