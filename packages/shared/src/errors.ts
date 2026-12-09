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
  /**
   * The login throttle lives in Redis. Kept distinct from
   * `SESSION_STORE_UNAVAILABLE` even though both mean "Redis is down", because
   * the operator reading the log needs to know which subsystem failed and the
   * client should not be told to "log in again" over a limiter outage.
   */
  RATE_LIMIT_UNAVAILABLE: 503,
  EMAIL_TAKEN: 409,
  EMAIL_NOT_VERIFIED: 403,
  /**
   * Distinct from `VALIDATION_ERROR` on purpose: a rejected password is not a
   * malformed request. It is well-formed and the server is saying "choose a
   * better one", which the UI must present as guidance next to the field rather
   * than as a generic form error.
   */
  WEAK_PASSWORD: 422,
  TOKEN_INVALID: 400,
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
  /**
   * The tenant was deleted and is inside its grace window (edgeCases Q17).
   *
   * `410`, not `404`: the organization existed, the caller is a member of it,
   * and the honest answer is "this workspace is closed and will be purged on
   * <date>" rather than a bare not-found that reads like a typo in the URL.
   */
  ORGANIZATION_DELETED: 410,
  /**
   * The requested slug is taken — by a live tenant, or by the recorded history
   * of one that renamed itself (edgeCases Q16).
   *
   * A distinct code from `CONFLICT` because the answer is one field: the screen
   * highlights the slug input and offers no other advice.
   */
  SLUG_TAKEN: 409,

  // workflow
  ILLEGAL_TRANSITION: 409,
  STALE_VERSION: 409,
  REOPEN_WINDOW_EXPIRED: 409,
  CAPACITY_EXCEEDED: 409,
  DEPTH_EXCEEDED: 400,
  RESTORE_CONFLICT: 409,
  EXPORT_TOO_LARGE: 413,

  // SLA
  /**
   * Two active policies would cover the same scope. Distinct from `CONFLICT`
   * because the answer a person needs is "which scope", and the field-level detail
   * names it.
   */
  POLICY_EXISTS: 409,
  /**
   * The version being edited has already been superseded. Its instances pinned the
   * numbers it had; editing it in place would rewrite their history.
   */
  POLICY_SUPERSEDED: 409,

  // role-based access control
  /**
   * The actor tried to grant (or deny) a permission they do not hold themselves.
   *
   * A distinct code because the answer is specific and actionable — "this line of
   * the matrix is not yours to decide" — and because a client that only saw
   * `FORBIDDEN` would blame the route instead of the row (edgeCases Q21).
   */
  PERMISSION_NOT_HELD: 403,
  /**
   * One of the six shipped roles cannot be renamed, re-granted or disabled.
   *
   * `409` rather than `403`: the caller is allowed to edit roles, and what stops
   * them is a property of *this* role. Duplicating it is the supported path
   * (edgeCases Q22).
   */
  SYSTEM_ROLE: 409,
  /** A tenant names its roles, and two roles with the same name are unreachable. */
  ROLE_NAME_TAKEN: 409,

  // demo sandbox (P13-T6)
  /**
   * A sandbox tenant has spent its request allowance (edge Q100).
   *
   * `429` and a code of its own rather than `RATE_LIMITED`: the request is
   * allowed, the *workspace* is spent, and the UI can say "this demo is full"
   * instead of "slow down", which would be wrong advice.
   */
  DEMO_QUOTA_EXCEEDED: 429,

  // files
  INVALID_FILE_TYPE: 400,
  FILE_TOO_LARGE: 413,
  UPLOAD_NOT_FOUND: 404,
  /**
   * A request already carries the documented maximum of five images (edge Q65).
   *
   * `409` rather than `413`: the upload itself was fine, the *request* is full,
   * and the answer a person can act on is "remove one first" — which a size error
   * would not say.
   */
  ATTACHMENT_LIMIT_REACHED: 409,
  /**
   * The PDF renderer is not usable right now.
   *
   * A separate code from `SERVICE_UNAVAILABLE` because the answer to the client is
   * specific ("the report cannot be produced"), and the answer to the operator is
   * specific too ("the browser is missing, or it died"): one is a retry, the other
   * is a deployment fact.
   */
  PDF_UNAVAILABLE: 503,

  // billing
  INVOICE_ALREADY_ISSUED: 409,
  PAYMENT_EXCEEDS_BALANCE: 400,
  /** An issued invoice whose stored snapshot is missing or fails its hash check. */
  INVOICE_PDF_MISSING: 409,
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
  /**
   * Headers the response must carry, e.g. `Retry-After` on a 429.
   *
   * Kept off `toJSON` on purpose: headers are transport, the body is the
   * contract. Putting them here rather than in each route means a service can
   * state the whole requirement of its error, and a caller that forgets to copy
   * the header cannot silently degrade the response.
   */
  readonly headers?: Record<string, string>;

  constructor(
    code: ErrorCode,
    status: number,
    message: string,
    details?: ErrorDetail[],
    headers?: Record<string, string>,
  ) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = status;
    if (details !== undefined) {
      this.details = details;
    }
    if (headers !== undefined) {
      this.headers = headers;
    }
    Error.captureStackTrace?.(this, AppError);
  }

  /** Builds an AppError using the code's default HTTP status. */
  static fromCode(
    code: ErrorCode,
    message: string,
    details?: ErrorDetail[],
    headers?: Record<string, string>,
  ): AppError {
    return new AppError(code, ERROR_CODES[code], message, details, headers);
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
