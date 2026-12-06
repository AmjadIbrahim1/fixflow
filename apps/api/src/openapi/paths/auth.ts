import {
  acceptedResponseSchema,
  changeEmailConfirmRequestSchema,
  changeEmailConfirmResponseSchema,
  changeEmailRequestSchema,
  forgotPasswordRequestSchema,
  loginRequestSchema,
  loginResponseSchema,
  meResponseSchema,
  registerRequestSchema,
  registerResponseSchema,
  resendVerificationRequestSchema,
  resetPasswordRequestSchema,
  resetPasswordResponseSchema,
  verifyEmailRequestSchema,
  verifyEmailResponseSchema,
} from '@fixflow/contracts';

// Side-effect import: installs `.openapi()` on Zod before the calls below run.
import '../extend-zod.js';
import { ErrorEnvelope, registry } from '../registry-core.js';

/**
 * OpenAPI entries for the auth module.
 *
 * Generated from the *contract* schemas rather than re-described by hand, so the
 * documentation and the validator are the same object. A field added to a
 * contract appears in the docs without anyone remembering to update them.
 *
 * Registration is invoked from `registry.ts` (not at module scope) because this
 * module imports the registry it registers into: at evaluation time the
 * registry's own exports do not exist yet.
 */
const RegisterRequest = registerRequestSchema.openapi('RegisterRequest');
const RegisterResponse = registerResponseSchema.openapi('RegisterResponse');
const VerifyEmailRequest = verifyEmailRequestSchema.openapi('VerifyEmailRequest');
const VerifyEmailResponse = verifyEmailResponseSchema.openapi('VerifyEmailResponse');
const ResendVerificationRequest = resendVerificationRequestSchema.openapi(
  'ResendVerificationRequest',
);
const AcceptedResponse = acceptedResponseSchema.openapi('AcceptedResponse');
const LoginRequest = loginRequestSchema.openapi('LoginRequest');
const LoginResponse = loginResponseSchema.openapi('LoginResponse');
const MeResponse = meResponseSchema.openapi('MeResponse');
const ForgotPasswordRequest = forgotPasswordRequestSchema.openapi('ForgotPasswordRequest');
const ResetPasswordRequest = resetPasswordRequestSchema.openapi('ResetPasswordRequest');
const ResetPasswordResponse = resetPasswordResponseSchema.openapi('ResetPasswordResponse');
const ChangeEmailRequest = changeEmailRequestSchema.openapi('ChangeEmailRequest');
const ChangeEmailConfirmRequest = changeEmailConfirmRequestSchema.openapi(
  'ChangeEmailConfirmRequest',
);
const ChangeEmailConfirmResponse = changeEmailConfirmResponseSchema.openapi(
  'ChangeEmailConfirmResponse',
);

export function registerAuthPaths(): void {
  const ValidationError = {
    description: 'The body did not satisfy the contract.',
    content: { 'application/json': { schema: ErrorEnvelope } },
  };
  const errorResponse = (description: string) => ({
    description,
    content: { 'application/json': { schema: ErrorEnvelope } },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/auth/register',
    tags: ['Auth'],
    summary: 'Create an account',
    description:
      'Creates an unverified account and queues a verification email. The account grants nothing until the address is verified. Answers 409 when the address is already registered — the one place the API reveals that, because the person needs to know to sign in instead.',
    request: {
      body: { content: { 'application/json': { schema: RegisterRequest } } },
    },
    responses: {
      201: {
        description: 'Account created; verification email queued.',
        content: { 'application/json': { schema: RegisterResponse } },
      },
      400: ValidationError,
      409: errorResponse('This address already has an account.'),
      422: errorResponse('The password is well-formed but too weak.'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/auth/verify-email',
    tags: ['Auth'],
    summary: 'Verify an email address',
    description:
      'Spends a single-use verification token. The same token cannot be used twice, and one older than 24 hours is refused.',
    request: {
      body: { content: { 'application/json': { schema: VerifyEmailRequest } } },
    },
    responses: {
      200: {
        description: 'The address is now verified.',
        content: { 'application/json': { schema: VerifyEmailResponse } },
      },
      400: errorResponse('The token is unknown or malformed.'),
      410: errorResponse('The token was already used, or has expired.'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/auth/resend-verification',
    tags: ['Auth'],
    summary: 'Re-send the verification link',
    description:
      'Always answers 202, whether the address is unknown, already verified, or was asked for less than a minute ago. The uniform response is deliberate: a distinguishable one would let anyone probe which addresses have accounts.',
    request: {
      body: { content: { 'application/json': { schema: ResendVerificationRequest } } },
    },
    responses: {
      202: {
        description: 'Accepted. One email per address per minute, at most.',
        content: { 'application/json': { schema: AcceptedResponse } },
      },
      400: ValidationError,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/auth/login',
    tags: ['Auth'],
    summary: 'Sign in',
    description:
      'Verifies the password and opens a session. On success the response carries `ff_session`: an HttpOnly, SameSite=Lax cookie containing a signed session id. Attempts are limited per client address *and* account (ten per fifteen minutes); a refused attempt answers 429 with a `Retry-After` header. A wrong password and an unknown address answer identically — same status, same code, same message, same timing — so the endpoint cannot be used to discover which addresses have accounts.',
    request: {
      body: { content: { 'application/json': { schema: LoginRequest } } },
    },
    responses: {
      200: {
        description: 'Signed in. The session id is in the `Set-Cookie` header, never in the body.',
        content: { 'application/json': { schema: LoginResponse } },
      },
      400: ValidationError,
      401: errorResponse('`INVALID_CREDENTIALS`: the address and password do not match.'),
      403: errorResponse(
        '`EMAIL_NOT_VERIFIED`: the address exists but its link was never used. A fresh link is queued.',
      ),
      429: errorResponse('`RATE_LIMITED`: too many attempts. See the `Retry-After` header.'),
      503: errorResponse('`RATE_LIMIT_UNAVAILABLE` or `SESSION_STORE_UNAVAILABLE`: Redis is down.'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/auth/logout',
    tags: ['Auth'],
    summary: 'Sign out',
    description:
      'Destroys the session named by the cookie and clears it. Idempotent: a missing, expired, or already-destroyed session still answers 204, so a user clicking twice never sees an error.',
    responses: {
      204: { description: 'The session is gone and the cookie has been cleared.' },
      403: errorResponse(
        '`CSRF_ORIGIN_REJECTED`: the request came from an origin the API does not serve.',
      ),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/auth/me',
    tags: ['Auth'],
    summary: 'Current user',
    description:
      'Resolves the session cookie to a user. Use on page load to decide between the app and the sign-in screen. Extended activity refreshes the session, in which case a new cookie is set on the response.',
    responses: {
      200: {
        description: 'The signed-in user.',
        content: { 'application/json': { schema: MeResponse } },
      },
      401: errorResponse('`SESSION_EXPIRED`: no valid session. Sign in again.'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/auth/forgot-password',
    tags: ['Auth'],
    summary: 'Request a password reset link',
    description:
      'Always answers 202 with the same body, whether the address is unknown, deactivated, flagged as bouncing, or was asked for less than a minute ago. Only the last of those sends mail, and none of the outcomes can be told apart from outside — this endpoint is reachable unauthenticated, so a distinguishable answer would be an account-existence oracle. The link is valid for 15 minutes and works once.',
    request: {
      body: { content: { 'application/json': { schema: ForgotPasswordRequest } } },
    },
    responses: {
      202: {
        description: 'Accepted. At most one reset email per address per minute.',
        content: { 'application/json': { schema: AcceptedResponse } },
      },
      400: ValidationError,
      429: errorResponse('`RATE_LIMITED`: too many requests. See the `Retry-After` header.'),
      503: errorResponse('`RATE_LIMIT_UNAVAILABLE`: Redis is down, so requests cannot be counted.'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/auth/reset-password',
    tags: ['Auth'],
    summary: 'Set a new password from a reset link',
    description:
      'Spends the token, sets the password, and destroys **every** session on the account, including any this browser held — a reset is what someone does when they believe another person has access. The cookie is cleared on the response. Following the link also proves control of the inbox, so an unverified address becomes verified.',
    request: {
      body: { content: { 'application/json': { schema: ResetPasswordRequest } } },
    },
    responses: {
      200: {
        description: 'The password is changed and all sessions are gone.',
        content: { 'application/json': { schema: ResetPasswordResponse } },
      },
      400: errorResponse('`TOKEN_INVALID`, or `VALIDATION_ERROR` for a malformed body.'),
      410: errorResponse('`TOKEN_USED` or `TOKEN_EXPIRED`: ask for a new link.'),
      422: errorResponse('`WEAK_PASSWORD`: well-formed but too weak. The link survives.'),
      503: errorResponse(
        '`SESSION_STORE_UNAVAILABLE`: the password changed, sessions were not revoked.',
      ),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/auth/change-email',
    tags: ['Auth'],
    summary: 'Ask to change the account email',
    description:
      'Starts a two-sided confirmation: one mail to the current address asking to *allow* the change, and one to the new address asking to *prove* it. Nothing changes until both are spent. Requires a session with a verified current address. Answers 409 if the new address already has an account, and 429 if a change was requested in the last minute.',
    security: [{ sessionCookie: [] }],
    request: {
      body: { content: { 'application/json': { schema: ChangeEmailRequest } } },
    },
    responses: {
      202: {
        description: 'Two confirmation emails queued. The account is unchanged.',
        content: { 'application/json': { schema: AcceptedResponse } },
      },
      400: errorResponse('`VALIDATION_ERROR`, including "same as the current address".'),
      401: errorResponse('`SESSION_EXPIRED`: sign in again.'),
      403: errorResponse('`EMAIL_NOT_VERIFIED` or `FORBIDDEN`: verify the current address first.'),
      409: errorResponse('`EMAIL_TAKEN`: the new address already belongs to an account.'),
      429: errorResponse('`RATE_LIMITED`: a change was requested in the last minute.'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/auth/change-email/confirm',
    tags: ['Auth'],
    summary: 'Confirm one side of an email change',
    description:
      'Unattended by a session on purpose: the two links arrive in two inboxes, possibly on two devices, and the token is the credential. Calling it with the old-side link answers `awaiting_other_confirmation` and leaves the account untouched; so does the new-side link. The second call applies the change and answers `changed`.',
    request: {
      body: { content: { 'application/json': { schema: ChangeEmailConfirmRequest } } },
    },
    responses: {
      200: {
        description: 'One side confirmed, or the change applied.',
        content: { 'application/json': { schema: ChangeEmailConfirmResponse } },
      },
      400: errorResponse('`TOKEN_INVALID`: the link is unknown or corrupted.'),
      409: errorResponse('`EMAIL_TAKEN`: the address was registered during the window.'),
      410: errorResponse('`TOKEN_USED` or `TOKEN_EXPIRED`: ask for a new change.'),
    },
  });

  // Registers the request/response models so they appear under `components`
  // instead of being inlined into every path that uses them.
  const components = [
    ['RegisterRequest', RegisterRequest],
    ['RegisterResponse', RegisterResponse],
    ['VerifyEmailRequest', VerifyEmailRequest],
    ['VerifyEmailResponse', VerifyEmailResponse],
    ['ResendVerificationRequest', ResendVerificationRequest],
    ['AcceptedResponse', AcceptedResponse],
    ['LoginRequest', LoginRequest],
    ['LoginResponse', LoginResponse],
    ['MeResponse', MeResponse],
    ['ForgotPasswordRequest', ForgotPasswordRequest],
    ['ResetPasswordRequest', ResetPasswordRequest],
    ['ResetPasswordResponse', ResetPasswordResponse],
    ['ChangeEmailRequest', ChangeEmailRequest],
    ['ChangeEmailConfirmRequest', ChangeEmailConfirmRequest],
    ['ChangeEmailConfirmResponse', ChangeEmailConfirmResponse],
  ] as const;

  for (const [name, schema] of components) {
    registry.register(name, schema);
  }
}
