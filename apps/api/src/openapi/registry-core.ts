// Imported first, for its side effect: the `.openapi()` patch must exist before
// any module below registers a schema.
import './extend-zod.js';

import { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';

/**
 * The registry instance and the schemas every path module shares.
 *
 * **Why this file exists (P13-T10).** `paths/*.ts` needs two values from the
 * aggregator — the `registry` instance to register on, and `ErrorEnvelope` to
 * reference in most routes — while the aggregator needs every `paths/*.ts` module
 * in order to call its registration function. With both sides in one file that is
 * a module-scope cycle of 18 files: `registry.ts → paths/assets.ts → registry.ts`.
 *
 * It worked, but only by luck of ordering: a path module is evaluated while
 * `registry.ts` is still on its import list, so `registry` and `ErrorEnvelope` are
 * in their temporal dead zone until `registry.ts` reaches their `const` lines.
 * Nothing reads them at module scope today — every use is inside a `register*`
 * function called later — and one future top-level read would turn a working
 * build into `Cannot access 'ErrorEnvelope' before initialization`.
 *
 * Splitting the instance out makes the graph a tree: `paths/*` depend on this
 * file, this file depends on nothing of ours, and `registry.ts` depends on both.
 * The served document is byte-identical; the cycle is gone.
 */
export const registry = new OpenAPIRegistry();

/** Reusable error envelope, matching what `errorHandler` actually emits. */
export const ErrorEnvelope = registry.register(
  'ErrorEnvelope',
  z
    .object({
      error: z.object({
        code: z.string().openapi({ example: 'VALIDATION_ERROR' }),
        message: z.string().openapi({ example: 'Invalid request' }),
        details: z
          .array(z.object({ path: z.string(), message: z.string() }))
          .optional()
          .openapi({ description: 'Present for validation failures.' }),
        requestId: z
          .string()
          .optional()
          .openapi({ description: 'Correlates the response with the server logs.' }),
      }),
    })
    .openapi('ErrorEnvelope'),
);
