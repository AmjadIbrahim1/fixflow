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
  return parseInput(schema, body);
}

/**
 * Validates a query string against a contract schema.
 *
 * Express hands query values over as `string | string[] | ParsedQs`, so a schema
 * that expects a string must see the raw value rather than a body-shaped one.
 * The error shape is identical to `parseBody`, so a client handles a bad `?q=`
 * exactly as it handles a bad JSON field.
 */
export function parseQuery<TSchema extends z.ZodTypeAny>(
  schema: TSchema,
  query: unknown,
): z.infer<TSchema> {
  return parseInput(schema, query);
}

/** Validates one path parameter (an id, a slug) with the same error shape. */
export function parseParam<TSchema extends z.ZodTypeAny>(
  schema: TSchema,
  value: unknown,
): z.infer<TSchema> {
  return parseInput(schema, value);
}

function parseInput<TSchema extends z.ZodTypeAny>(
  schema: TSchema,
  input: unknown,
): z.infer<TSchema> {
  const result = schema.safeParse(input);
  if (result.success) return result.data as z.infer<TSchema>;

  const details = result.error.issues.map((issue) => ({
    path: issue.path.join('.'),
    message: issue.message,
  }));

  throw new AppError('VALIDATION_ERROR', 400, 'بعض الحقول غير صالحة.', details);
}
