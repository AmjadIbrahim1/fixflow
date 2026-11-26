/**
 * Drizzle-kit entry point.
 *
 * drizzle-kit bundles the schema with esbuild and resolves specifiers as
 * literal file paths, so it cannot follow the `.js`-suffixed specifiers that
 * NodeNext ESM requires in `src/schema/index.ts`. This file lists the same
 * modules with extensionless imports, which drizzle-kit resolves to the `.ts`
 * sources.
 *
 * Keep the two in sync: a new schema module must be added here or migrations
 * will silently omit its table.
 */
export * from './users';
