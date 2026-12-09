/**
 * Whether a build should emit source maps.
 *
 * Published builds do not (P13-T18, F1 of the final audit): nothing uploads the
 * maps to Sentry, so they only expose the original TypeScript — 65 files and
 * 7.7 MB at the time of the audit. Local debugging opts back in explicitly:
 *
 *     SOURCE_MAPS=true pnpm -C apps/web build
 *
 * The rule lives in its own module so a test can exercise it without loading
 * the whole Vite config through esbuild (which the jsdom environment breaks).
 */
export function sourceMapsEnabled(environment: NodeJS.ProcessEnv = process.env): boolean {
  return environment['SOURCE_MAPS'] === 'true';
}
