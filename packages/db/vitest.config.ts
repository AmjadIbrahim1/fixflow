import { existsSync } from 'node:fs';
import { dirname, resolve as resolvePath } from 'node:path';

import { defineConfig } from 'vitest/config';

/**
 * Resolves `.js` specifiers that point at `.ts` sources.
 *
 * NodeNext ESM requires `./foo.js` in source, and TypeScript emits exactly that.
 * Vitest runs the sources directly, so without this mapping an import of
 * `./schema/index.js` fails even though `index.ts` sits right there.
 */
function nodeNextTsResolver() {
  return {
    name: 'nodenext-ts-resolver',
    enforce: 'pre' as const,
    resolveId(source: string, importer: string | undefined) {
      if (!importer || !source.startsWith('.') || !source.endsWith('.js')) return null;

      const tsCandidate = resolvePath(dirname(importer), `${source.slice(0, -3)}.ts`);
      return existsSync(tsCandidate) ? tsCandidate : null;
    },
  };
}

export default defineConfig({
  plugins: [nodeNextTsResolver()],
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 180_000,
    // Testcontainers boots a real database per file; running files in parallel
    // would start one container per file at once and exhaust memory.
    fileParallelism: false,
  },
});
