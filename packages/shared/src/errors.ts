/**
 * Stable machine-readable error codes.
 *
 * The value is the default HTTP status. Clients branch on `code`, never on the
 * message, so messages can be translated or reworded without breaking callers.
 */
export const ERROR_CODES = {
  // generic
  VALIDATION_ERROR: 400,
  NOT_FOUND: 404,
  CONFLICT: 409,
  FORBIDDEN: 403,
  UNAUTHORIZED: 401,
  RATE_LIMITED: 429,
  PAYLOAD_TOO_LARGE: 413,
  INTERNAL_ERROR: 500,
  SERVICE_UNAVAILABLE: 503,

  // auth & session
  INVALID_CREDENTIALS: 401,
  SESSION_EXPIRED: 401,
  SESSION_STORE_UNAVAILABLE: 503,
  EMAIL_TAKEN: 409,
  EMAIL_NOT_VERIFIED: 403,
  /**
   * Distinct from `VALIDATION_ERROR` on purpose: a rejected password is not a
   * malformed request. It is well-formed and the server is saying "choose a
   * better one", which the UI must present as guidance next to the field rather
   * than as a generic form error.
   */
  WEAK_PASSWORD: 422,
  TOKEN_INVALID: 410,
  TOKEN_EXPIRED: 410,
  TOKEN_USED: 410,
  CSRF_ORIGIN_REJECTED: 403,

  // tenancy & membership
  TENANT_IN_BODY: 400,
  TENANT_CONTEXT_MISSING: 500,
  TENANT_MISMATCH: 403,
  MEMBERSHIP_PENDING: 403,
  MEMBERSHIP_REJECTED: 403,
  SINGLE_MEMBERSHIP: 409,
  LAST_ADMIN: 409,

  // workflow
  ILLEGAL_TRANSITION: 409,
  STALE_VERSION: 409,
  REOPEN_WINDOW_EXPIRED: 409,
  CAPACITY_EXCEEDED: 409,
  DEPTH_EXCEEDED: 400,
  RESTORE_CONFLICT: 409,
  EXPORT_TOO_LARGE: 413,

  // files
  INVALID_FILE_TYPE: 400,
  FILE_TOO_LARGE: 413,
  UPLOAD_NOT_FOUND: 404,

  // billing
  INVOICE_ALREADY_ISSUED: 409,
  PAYMENT_EXCEEDS_BALANCE: 400,
} as const;

export type ErrorCode = keyof typeof ERROR_CODES;

export interface ErrorDetail {
  path: string;
  message: string;
  code?: string;
}

/**
 * The single error type thrown by services and translated to an HTTP response
 * by the error-handling middleware.
 */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details?: ErrorDetail[];

  constructor(code: ErrorCode, status: number, message: string, details?: ErrorDetail[]) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = status;
    if (details !== undefined) {
      this.details = details;
    }
    Error.captureStackTrace?.(this, AppError);
  }

  /** Builds an AppError using the code's default HTTP status. */
  static fromCode(code: ErrorCode, message: string, details?: ErrorDetail[]): AppError {
    return new AppError(code, ERROR_CODES[code], message, details);
  }

  /** Serialises to the API's error envelope: `{ error: { … } }`. */
  toJSON(requestId?: string): {
    error: { code: ErrorCode; message: string; details?: ErrorDetail[]; requestId?: string };
  } {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(this.details !== undefined ? { details: this.details } : {}),
        ...(requestId !== undefined ? { requestId } : {}),
      },
    };
  }
}

/** Narrowing helper that works across package boundaries and realms. */
export function isAppError(value: unknown): value is AppError {
  return value instanceof AppError;
}
