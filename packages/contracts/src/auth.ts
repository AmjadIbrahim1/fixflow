import { LOCALES } from '@fixflow/shared';
import { z } from 'zod';

/**
 * Auth request/response contracts.
 *
 * These schemas are the single definition of the wire format: the API validates
 * with them, the generated OpenAPI document is built from them, and the web
 * client imports the inferred types. If a field is not here, it is not part of
 * the contract.
 */

/**
 * Email is normalised (trimmed, lower-cased) at the boundary, not at each use
 * site. `users.email` is stored lower-cased, so accepting `Owner@Example.com`
 * here and comparing later is how duplicate accounts get created.
 */
export const emailSchema = z
  .string()
  .trim()
  .min(3)
  .max(254)
  .email()
  .transform((value) => value.toLowerCase());

/**
 * Shape and length only. Whether a password is *strong* depends on the email
 * address it belongs to (a password containing your own address is weak), so
 * that judgement lives in the API's `assertPasswordStrength`, which knows both.
 */
export const passwordSchema = z
  .string()
  .min(10, { message: 'password must be at least 10 characters' })
  .max(128, { message: 'password must be at most 128 characters' });

export const personNameSchema = z.string().trim().min(1).max(120);

export const localeSchema = z.enum(LOCALES);

export const registerRequestSchema = z
  .object({
    name: personNameSchema,
    email: emailSchema,
    password: passwordSchema,
    locale: localeSchema.optional(),
  })
  .strict();

export const registerResponseSchema = z.object({
  userId: z.string().uuid(),
  requiresEmailVerification: z.literal(true),
});

export const verifyEmailRequestSchema = z
  .object({
    token: z.string().min(20).max(200),
  })
  .strict();

export const verifyEmailResponseSchema = z.object({
  verified: z.literal(true),
});

/**
 * Resend deliberately takes an email rather than a user id: the endpoint is
 * reachable while unauthenticated, and asking for an id would let anyone probe
 * which ids exist.
 */
export const resendVerificationRequestSchema = z
  .object({
    email: emailSchema,
  })
  .strict();

/**
 * The response to both "sent" and "we will not tell you whether that address
 * exists". Uniform by design: a 404 here would turn the endpoint into an
 * account-existence oracle.
 */
export const acceptedResponseSchema = z.object({
  accepted: z.literal(true),
});

/**
 * Login accepts any non-empty password, deliberately.
 *
 * `passwordSchema` enforces a 10-character minimum for *new* passwords. Applying
 * it here would reject an existing user whose password predates the current
 * policy, and would disclose part of that policy to whoever is guessing. On
 * login the only question is whether the credentials match.
 */
export const loginRequestSchema = z
  .object({
    email: emailSchema,
    password: z.string().min(1).max(128),
  })
  .strict();

export const loginResponseSchema = z.object({
  userId: z.string().uuid(),
  /**
   * The tenant the session is acting in. Null until membership resolution can
   * pick exactly one organisation for this user.
   */
  activeTenantId: z.string().uuid().nullable(),
});

/** The authenticated caller, as the web client needs it to render its shell. */
export const meResponseSchema = z.object({
  id: z.string().uuid(),
  email: z.string(),
  name: z.string(),
  locale: localeSchema,
  emailVerifiedAt: z.string().datetime().nullable(),
  activeTenantId: z.string().uuid().nullable(),
});

export type RegisterRequest = z.infer<typeof registerRequestSchema>;
export type RegisterResponse = z.infer<typeof registerResponseSchema>;
export type VerifyEmailRequest = z.infer<typeof verifyEmailRequestSchema>;
export type VerifyEmailResponse = z.infer<typeof verifyEmailResponseSchema>;
export type ResendVerificationRequest = z.infer<typeof resendVerificationRequestSchema>;
export type AcceptedResponse = z.infer<typeof acceptedResponseSchema>;
export type LoginRequest = z.infer<typeof loginRequestSchema>;
export type LoginResponse = z.infer<typeof loginResponseSchema>;
export type MeResponse = z.infer<typeof meResponseSchema>;
