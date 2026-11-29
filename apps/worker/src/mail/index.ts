import { createResendMailDriver } from './resend.js';
import { createSmtpMailDriver } from './smtp.js';

import type { MailDriver } from '@fixflow/shared';

/**
 * Picks the transport from configuration (P8-T2).
 *
 * The choice is made once, at worker startup, and the rest of the process only
 * sees `MailDriver`. A misconfiguration is a startup error — a worker that runs
 * with `MAIL_DRIVER=resend` and no key would otherwise accept every job and fail
 * every one of them five times.
 */
export interface MailConfig {
  driver: 'smtp' | 'resend';
  from: string;
  smtp: {
    host: string;
    port: number;
    user?: string;
    password?: string;
    allowInsecureTls?: boolean;
  };
  resendApiKey?: string;
  /** Tests inject this; production uses the global `fetch`. */
  fetchImpl?: typeof fetch;
}

export function createMailDriver(config: MailConfig): MailDriver {
  if (config.driver === 'resend') {
    if (config.resendApiKey === undefined || config.resendApiKey === '') {
      throw new Error('RESEND_API_KEY is required when MAIL_DRIVER=resend');
    }

    return createResendMailDriver({
      apiKey: config.resendApiKey,
      from: config.from,
      ...(config.fetchImpl === undefined ? {} : { fetchImpl: config.fetchImpl }),
    });
  }

  return createSmtpMailDriver({
    host: config.smtp.host,
    port: config.smtp.port,
    from: config.from,
    ...(config.smtp.user === undefined ? {} : { user: config.smtp.user }),
    ...(config.smtp.password === undefined ? {} : { password: config.smtp.password }),
    ...(config.smtp.allowInsecureTls === undefined
      ? {}
      : { allowInsecureTls: config.smtp.allowInsecureTls }),
  });
}

export { createResendMailDriver } from './resend.js';
export { createSmtpMailDriver } from './smtp.js';
