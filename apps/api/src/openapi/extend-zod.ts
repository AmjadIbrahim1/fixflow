import { extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';

/**
 * Patches Zod with `.openapi(…)`.
 *
 * The patch is global and must run before any module calls `.openapi()`. ESM
 * evaluates imports in order, so every module that needs the patch imports this
 * one *first*; that is more reliable than hoping the application entry point
 * happens to import the registry before the modules that register into it.
 *
 * Imported for its side effect — the exported `z` is the same instance.
 */
extendZodWithOpenApi(z);

export { z };
