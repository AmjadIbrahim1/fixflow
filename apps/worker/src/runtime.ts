import { Worker } from 'bullmq';


import { deadLetterEntry, type DeadLetterSink } from './dead-letter.js';
import { readTenantId, runJob, type WorkerProcessor } from './processor.js';
import { drainWorkers, type DrainResult, type DrainableWorker } from './shutdown.js';

import type { LogFn } from './logger.js';
import type { QueueName } from './queues.js';
import type { ErrorReporter } from './reporter.js';
import type { Database } from '@fixflow/db';
import type { ConnectionOptions, Job } from 'bullmq';

/**
 * The BullMQ worker runtime (P8-T1).
 *
 * One `Worker` per queue, because BullMQ assigns a queue's jobs to whoever is
 * listening on it, and a single worker listening on seven queues with one
 * concurrency setting would let a slow export starve authentication mail. Per
 * queue also means the concurrency can differ per queue later without a redesign.
 *
 * The runtime owns exactly two BullMQ concerns: handing each job to `runJob`, and
 * deciding — on `failed` — whether the retry budget is spent. Everything about
 * what a job *means* lives in the processor.
 */
export interface WorkerRuntimeConfig {
  connection: ConnectionOptions;
  /** How many jobs one queue's worker runs at once. */
  concurrency: number;
  db: Database;
  deadLetter: DeadLetterSink;
  reporter: ErrorReporter;
  log: LogFn;
  /** One spec per queue. A queue without a spec gets no worker. */
  processors: readonly WorkerProcessor[];
}

export interface WorkerRuntime {
  /** Attaches workers and starts consuming. */
  start: () => void;
  /** Stops intake, drains in-flight jobs, disconnects. Idempotent. */
  shutdown: () => Promise<DrainResult>;
  /** Queue names this runtime is consuming. */
  consuming: () => QueueName[];
}

export function createWorkerRuntime(config: WorkerRuntimeConfig): WorkerRuntime {
  const workers: Worker[] = [];
  let shuttingDown: Promise<DrainResult> | undefined;

  const consuming = (): QueueName[] => config.processors.map((spec) => spec.queue);

  return {
    consuming,

    start(): void {
      for (const spec of config.processors) {
        const worker = new Worker(
          spec.queue,
          async (job: Job) => runJob(spec, job, config),
          {
            connection: config.connection,
            concurrency: config.concurrency,
          },
        );

        // A worker's `error` event is about the connection, not the job. Without
        // a listener it is an unhandled event and takes the process down.
        worker.on('error', (error: unknown) => {
          config.log('worker error', {
            queue: spec.queue,
            error: error instanceof Error ? error.message : String(error),
          });
        });

        worker.on('failed', (job: Job | undefined, error: Error | undefined) => {
          if (job === undefined) return;

          const attempts = job.opts.attempts ?? 1;
          if (job.attemptsMade < attempts) {
            // Not the last attempt: BullMQ will back off and retry. `runJob`
            // already reported the failure; dead-lettering now would be a false
            // record of a job that may still succeed.
            return;
          }

          const reason = error?.message ?? 'job failed without an error';
          void config.deadLetter
            .record(
              deadLetterEntry({
                job,
                queue: spec.queue,
                reason,
                tenantId: readTenantId(job.data),
              }),
            )
            .then(() => {
              config.log('job exhausted its retries; dead-lettered', {
                queue: spec.queue,
                jobId: job.id,
                attemptsMade: job.attemptsMade,
                reason,
              });
            })
            .catch((deadLetterError: unknown) => {
              config.log('failed to record a dead letter', {
                queue: spec.queue,
                jobId: job.id,
                error:
                  deadLetterError instanceof Error ? deadLetterError.message : String(deadLetterError),
              });
            });
        });

        worker.on('completed', (job: Job, result: unknown) => {
          config.log('job completed', {
            queue: spec.queue,
            jobId: job.id,
            outcome: typeof result === 'string' ? result : 'done',
          });
        });

        workers.push(worker);
        config.log('worker listening', { queue: spec.queue, concurrency: config.concurrency });
      }
    },

    shutdown(): Promise<DrainResult> {
      // Idempotent: a second SIGTERM while draining must not start a second drain.
      shuttingDown ??= drainWorkers(workers as unknown as DrainableWorker[], {
        timeoutMs: 20_000,
        log: config.log,
      });
      return shuttingDown;
    },
  };
}
