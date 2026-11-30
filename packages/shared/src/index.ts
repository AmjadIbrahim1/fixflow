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
export { PERMISSIONS, SYSTEM_ROLES, can, evaluatePermissions } from './permissions.js';
export type {
  PermissionEffect,
  PermissionGrant,
  PermissionKey,
  RoleGrants,
  SystemRoleDefinition,
  SystemRoleKey,
} from './permissions.js';
