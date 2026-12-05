import { redirectMailToDevInbox } from './redirect.js';
import { createResendMailDriver, type ResendEmailsClient } from './resend.js';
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
  /**
   * The value of `NODE_ENV` (default `production` where it matters: a caller
   * that forgets it must never redirect mail).
   */
  environment?: string;
  /**
   * Where every development message is delivered instead of its real recipient
   * (see `redirect.ts`). Ignored in production.
   */
  devTestEmail?: string;
  /**
   * Tests inject the Resend SDK client; production builds it from the key. This
   * is what keeps `pnpm test` from ever reaching the network.
   */
  resendClient?: ResendEmailsClient;
}

function buildDriver(config: MailConfig): MailDriver {
  if (config.driver === 'resend') {
    if (config.resendClient === undefined && (config.resendApiKey ?? '') === '') {
      throw new Error('RESEND_API_KEY is required when MAIL_DRIVER=resend');
    }

    return createResendMailDriver({
      ...(config.resendApiKey === undefined ? {} : { apiKey: config.resendApiKey }),
      from: config.from,
      ...(config.resendClient === undefined ? {} : { client: config.resendClient }),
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

export function createMailDriver(config: MailConfig): MailDriver {
  const driver = buildDriver(config);

  return redirectMailToDevInbox(driver, {
    // A caller that does not say where it runs is treated as production: the
    // safe direction for a redirect is "do not".
    environment: config.environment ?? 'production',
    ...(config.devTestEmail === undefined ? {} : { devTestEmail: config.devTestEmail }),
  });
}
