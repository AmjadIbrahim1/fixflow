export { AppError, ERROR_CODES, isAppError } from './errors.js';
export {
  EMAIL_TEMPLATES,
  MailDeliveryError,
  emailIdempotencyKey,
  isPermanentMailError,
  isRecipientRejectedMailError,
  renderEmail,
} from './email/index.js';
export type {
  EmailIdempotencyInput,
  EmailTemplate,
  MailDriver,
  OutboundMail,
  RenderableEmail,
  RenderedEmail,
} from './email/index.js';
export type { ErrorCode, ErrorDetail } from './errors.js';
export { isUuid, uuidv7 } from './ids.js';
export {
  REQUEST_EXPORT_COLUMNS,
  WORK_ORDER_EXPORT_COLUMNS,
  exportHeader,
  exportLine,
  requestExportCells,
  workOrderExportCells,
} from './export-layout.js';
export type { RequestExportValues, WorkOrderExportValues } from './export-layout.js';
export {
  MAX_EXPORT_ROWS,
  csvCell,
  csvHeader,
  csvRow,
  csvStreamHeader,
  escapeFormula,
  isRiskyCell,
} from './csv.js';
export type { CsvValue } from './csv.js';
export { DEFAULT_LOCALE, LOCALES, directionOf } from './locale.js';
export {
  CANCEL_REASONS,
  REQUEST_PRIORITIES,
  REQUEST_STATUSES,
  TERMINAL_STATUSES,
  assertTransition,
  canTransition,
  isTerminalStatus,
  nextStatuses,
  transitionRequiresReason,
} from './request-status.js';
export type {
  CancelReason,
  RequestActor,
  RequestPriority,
  RequestStatus,
} from './request-status.js';
export { WORK_ORDER_STATUSES, aggregateRequestStatus } from './work-order-aggregation.js';
export type { WorkOrderStatus, WorkOrderStatusRow } from './work-order-aggregation.js';
export {
  QUOTE_STATUSES,
  QUOTE_TRANSITIONS,
  canTransitionQuote,
  isApprovedQuote,
  isSettledQuote,
} from './quote-status.js';
export type { QuoteStatus } from './quote-status.js';
export {
  INVOICE_STATUSES,
  INVOICE_TRANSITIONS,
  MAX_INVOICE_MINOR_UNITS,
  PAYMENT_METHODS,
  assertInvoiceTransition,
  assertPaymentWithinBalance,
  canTransitionInvoice,
  computeInvoiceTotals,
  invoiceBalanceMinor,
  invoicePdfObjectKey,
  invoiceStatusForPayments,
  minorUnitsToMoney,
  moneyToMinorUnits,
} from './invoice-status.js';
export type {
  InvoiceStatus,
  InvoiceTotals,
  InvoiceTransitionOptions,
  PaymentMethod,
} from './invoice-status.js';
export {
  MAX_PREVENTIVE_INTERVAL_DAYS,
  MIN_PREVENTIVE_INTERVAL_DAYS,
  PREVENTIVE_DAY_MS,
  PREVENTIVE_MODES,
  isPreventiveMode,
  isScheduleDue,
  missedCycles,
  nextSlotAfter,
  preventiveIntervalMs,
  resumeFromCompletion,
} from './preventive.js';
export type { PreventiveMode } from './preventive.js';
export {
  REALTIME_CLIENT_EVENTS,
  REALTIME_EVENTS,
  realtimeAudience,
  realtimeRooms,
  realtimeWireEvent,
} from './realtime.js';
export type {
  RealtimeClientEventName,
  RealtimeEventName,
  RealtimeSignal,
  RealtimeSignalType,
} from './realtime.js';
export {
  NOTIFICATION_CHANNELS,
  NOTIFICATION_TYPES,
  isNotificationChannel,
  isNotificationType,
  notificationDedupeKey,
} from './notifications.js';
export type { NotificationChannel, NotificationType } from './notifications.js';
export { NOTIFICATION_DIGEST_WINDOW_MS, notificationDigestJobId } from './notification-digest.js';
export type { NotificationDigestJobInput } from './notification-digest.js';
export {
  AUTO_CLOSE_MS,
  DAY_MS,
  ORGANIZATION_GRACE_MS,
  PENDING_UPLOAD_TTL_MS,
  RESOLUTION_REMINDER_MS,
  RESPONSE_TIMEOUT_MS,
  SOFT_DELETE_RETENTION_MS,
  STALE_IN_PROGRESS_MS,
  evaluateResolutionFollowUp,
  evaluateWorkOrderReminder,
  reminderBucketKey,
  reminderDayKey,
} from './reminders.js';
export type {
  ResolutionFollowUp,
  ResolutionFollowUpInput,
  WorkOrderReminder,
  WorkOrderReminderInput,
  WorkOrderReminderStage,
} from './reminders.js';
export {
  AT_RISK_THRESHOLD,
  completeClock,
  computeDeadlines,
  effectiveDueAt,
  markResponded,
  pauseClock,
  pausesClock,
  priorityMultiplier,
  restartForReopen,
  responseMissed,
  resumeClock,
  slaState,
} from './sla.js';
export type { SlaClock, SlaPolicyTiming, SlaState, SlaStateInput } from './sla.js';
export type { Locale } from './locale.js';
export { scrubCredentials, scrubSentryEvent, scrubText } from './observability.js';
export type { SentryEventLike } from './observability.js';
export { PERMISSIONS, SYSTEM_ROLES, can, evaluatePermissions } from './permissions.js';
export {
  DEFAULT_MAX_OPEN_WORK_ORDERS,
  DEFAULT_ORGANIZATION_SETTINGS,
  MAX_OPEN_WORK_ORDERS_LIMIT,
  isTimeZone,
  isValidWorkOrderCap,
  mergeOrganizationSettings,
  readOrganizationSettings,
} from './organization-settings.js';
export type { OrganizationSettings } from './organization-settings.js';
export type {
  PermissionEffect,
  PermissionGrant,
  PermissionKey,
  RoleGrants,
  SystemRoleDefinition,
  SystemRoleKey,
} from './permissions.js';
/**
 * The storage **interface** is re-exported here; the drivers are not.
 *
 * A type-only export is erased before bundling, so it cannot pull `node:fs` into
 * the browser bundle. The implementations still live on the
 * `@fixflow/shared/storage` subpath, which is the one place a Node caller chooses
 * the filesystem driver.
 */
export type { StorageDriver } from './storage.js';
