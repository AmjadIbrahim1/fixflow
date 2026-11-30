export { EMAIL_TEMPLATES, renderEmail } from './templates.js';
export type { EmailTemplate, RenderableEmail, RenderedEmail } from './templates.js';
export { emailIdempotencyKey } from './idempotency.js';
export type { EmailIdempotencyInput } from './idempotency.js';
export { MailDeliveryError, isPermanentMailError, isRecipientRejectedMailError } from './mailer.js';
export type { MailDriver, OutboundMail } from './mailer.js';
