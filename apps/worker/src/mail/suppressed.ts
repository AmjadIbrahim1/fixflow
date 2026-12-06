import type { MailDriver } from '@fixflow/shared';

/** Where a suppressed send is reported. Matches the worker's structured logger. */
type LogFn = (message: string, meta?: Record<string, unknown>) => void;

/**
 * The sandbox email driver (P13-T6 / edge Q100).
 *
 * In demo mode the worker must still **consume** the `email` queue — a job that
 * is never handled retries, then dead-letters, and a demo queue slowly fills with
 * garbage — but nothing may leave the process. So the driver accepts every
 * message, reports it as suppressed, and returns success.
 *
 * It is a factory in its own module rather than a closure inside `main.ts` for one
 * reason: the plan's test line is "demo mode never sends real email (driver stub
 * asserts)", and a closure in the entrypoint cannot be asserted without starting
 * the whole worker. This one takes its log as an argument and touches no
 * transport at all.
 */
export function createSuppressedMailDriver(log?: LogFn): MailDriver {
  return {
    async send(mail) {
      log?.('outbound email is disabled; message not sent', { to: mail.to });
    },
  };
}
