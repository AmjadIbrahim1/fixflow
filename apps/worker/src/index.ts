import { createWorkerRuntime, type WorkerRuntime } from './runtime.js';

import type { LogFn } from './logger.js';

/**
 * Composition root for the worker (P8-T1).
 *
 * Kept free of I/O so that `main.ts` is the only file that reads the environment,
 * opens sockets, and installs signal handlers. A test can therefore start the
 * runtime against a fake connection, and `main.ts` stays a list of wires that can
 * be read top to bottom.
 */

export { createWorkerRuntime };
export type { WorkerRuntime, LogFn };
