import {
  acceptedResponseSchema,
  registerRequestSchema,
  registerResponseSchema,
  resendVerificationRequestSchema,
  verifyEmailRequestSchema,
  verifyEmailResponseSchema,
} from '@fixflow/contracts';

// Side-effect import: installs `.openapi()` on Zod before the calls below run.
import '../extend-zod.js';
import { ErrorEnvelope, registry } from '../registry.js';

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

  // Registers the request/response models so they appear under `components`
  // instead of being inlined into every path that uses them.
  const components = [
    ['RegisterRequest', RegisterRequest],
    ['RegisterResponse', RegisterResponse],
    ['VerifyEmailRequest', VerifyEmailRequest],
    ['VerifyEmailResponse', VerifyEmailResponse],
    ['ResendVerificationRequest', ResendVerificationRequest],
    ['AcceptedResponse', AcceptedResponse],
  ] as const;

  for (const [name, schema] of components) {
    registry.register(name, schema);
  }
}
