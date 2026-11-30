/**
 * The transport seam between rendering and delivery (P8-T2).
 *
 * The API no longer owns an SMTP client. It enqueues a template name and its
 * variables; the worker renders the message and hands the finished parts to a
 * `MailDriver`. SMTP (Mailpit in development, any relay in production) and
 * Resend are interchangeable behind this one method.
 *
 * A driver reports *permanence*, not merely failure. A timeout is worth retrying;
 * "this mailbox does not exist" is not, and retrying it five times is how a
 * sender earns a reputation problem. The worker uses that distinction to mark
 * the address invalid and stop sending to it (edgeCases Q72).
 */

export interface OutboundMail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface MailDriver {
  send(mail: OutboundMail): Promise<void>;
  /** Releases pooled connections. Optional: the HTTP driver holds none. */
  close?(): void | Promise<void>;
}

export class MailDeliveryError extends Error {
  constructor(
    message: string,
    /** True when retrying cannot help: the address or message is rejected. */
    readonly permanent: boolean,
    /**
     * True only when the *recipient* was rejected (unknown mailbox, hard bounce).
     * A permanent sender/domain/API-key failure is also not retryable, but marking
     * the address invalid for it would suppress every future email to a good user.
     */
    readonly recipientRejected = false,
  ) {
    super(message);
    this.name = 'MailDeliveryError';
  }
}

/**
 * True only for a rejection that says the address itself is bad.
 *
 * The worker uses this — not `isPermanentMailError` — for `users.email_invalid`.
 * A 401 from Resend or `550 relay denied` from a misconfigured SMTP host is
 * permanent for this attempt but says nothing about the recipient's mailbox.
 */
export function isRecipientRejectedMailError(error: unknown): boolean {
  if (error instanceof MailDeliveryError) return error.recipientRejected;

  if (typeof error === 'object' && error !== null) {
    if ((error as { code?: unknown }).code === 'EENVELOPE') return true;

    const response = (error as { response?: unknown }).response;
    // nodemailer puts the server's line here: "550 5.1.1 User unknown".
    if (typeof response === 'string' && /\b5\.1\.\d\b/.test(response)) return true;
  }

  return false;
}

/**
 * Classifies a failure.
 *
 * Drivers wrap their own errors in `MailDeliveryError`, but this also recognises
 * nodemailer's raw shape so an adapter that forgets to wrap one does not turn a
 * hard bounce into an infinite retry.
 */
export function isPermanentMailError(error: unknown): boolean {
  if (error instanceof MailDeliveryError) return error.permanent;

  if (typeof error === 'object' && error !== null) {
    const responseCode = (error as { responseCode?: unknown }).responseCode;
    if (typeof responseCode === 'number' && responseCode >= 500) return true;

    // nodemailer uses EENVELOPE for a rejected recipient, which is permanent.
    if ((error as { code?: unknown }).code === 'EENVELOPE') return true;
  }

  return false;
}
