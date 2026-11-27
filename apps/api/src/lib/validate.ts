import { AppError } from '@fixflow/shared';

import type { z } from 'zod';


/**
 * Validates a request body against a contract schema.
 *
 * Failures become `VALIDATION_ERROR` (400) with per-field `details`, because the
 * UI needs to highlight the offending input rather than show a generic banner.
 * The contract's own message is passed through: the schema author already wrote
 * it for a person.
 *
 * Issue paths are joined with `.` so a nested field arrives as `address.city` —
 * the same shape the client uses to address its inputs.
 */
export function parseBody<TSchema extends z.ZodTypeAny>(
  schema: TSchema,
  body: unknown,
): z.infer<TSchema> {
  const result = schema.safeParse(body);
  if (result.success) return result.data as z.infer<TSchema>;

  const details = result.error.issues.map((issue) => ({
    path: issue.path.join('.'),
    message: issue.message,
  }));

  throw new AppError('VALIDATION_ERROR', 400, 'بعض الحقول غير صالحة.', details);
}
