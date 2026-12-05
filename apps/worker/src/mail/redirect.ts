import type { MailDriver, OutboundMail } from '@fixflow/shared';

/**
 * The development mailbox redirect (2026-12-04).
 *
 * From the moment a developer configures a real provider key, every notification
 * path in the product becomes capable of mailing a real person: a resident who
 * registered with a real address, a seeded demo account, an invitation to a
 * colleague. That is not something to discover by reading a log line that says
 * "sent".
 *
 * The rule is one place, not a condition at each call site:
 *
 * - outside production, when `DEV_TEST_EMAIL` is set, **every** message goes to
 *   that address;
 * - the subject is prefixed `[DEV] ` so a mailbox holding both kinds of mail is
 *   readable at a glance;
 * - a subject that already carries the prefix is not prefixed twice.
 *
 * Deliberately narrow: production is untouched (the redirect can never fire
 * there, even if a stray `DEV_TEST_EMAIL` is set), and with no address
 * configured the driver behaves exactly as before.
 */
export interface DevRedirectOptions {
  /** The value of `NODE_ENV`. Only `production` disables the redirect. */
  environment: string;
  /** The mailbox that receives every development message. */
  devTestEmail?: string | undefined;
}

const DEV_SUBJECT_PREFIX = '[DEV] ';

/** Prefixes a subject unless it already has one. */
function withDevPrefix(subject: string): string {
  return subject.startsWith(DEV_SUBJECT_PREFIX) ? subject : `${DEV_SUBJECT_PREFIX}${subject}`;
}

/**
 * Wraps a driver so development mail lands in one inbox.
 *
 * The wrapper delegates `close` so a caller that built an SMTP transport still
 * owns it — a redirect that swallowed the transport would leak a connection
 * pool on every shutdown.
 */
export function redirectMailToDevInbox(
  driver: MailDriver,
  options: DevRedirectOptions,
): MailDriver {
  const target = options.devTestEmail?.trim();
  if (options.environment === 'production' || target === undefined || target === '') {
    return driver;
  }

  return {
    async send(mail: OutboundMail): Promise<void> {
      await driver.send({
        ...mail,
        to: target,
        subject: withDevPrefix(mail.subject),
      });
    },
    ...(driver.close === undefined ? {} : { close: () => driver.close?.() }),
  };
}
