import { existsSync } from 'node:fs';
import { dirname, resolve as resolvePath } from 'node:path';

/**
 * Resolves `.js` specifiers that point at `.ts` sources.
 *
 * NodeNext ESM requires `./foo.js` in source and TypeScript emits exactly that.
 * Vitest runs the sources directly, so an import of `./app.js` fails even though
 * `app.ts` sits right there. This plugin maps the specifier back to the source
 * file before Vite's own resolution gives up.
 */
export function nodeNextTsResolver() {
  return {
    name: 'nodenext-ts-resolver',
    enforce: 'pre',
    resolveId(source, importer) {
      if (!importer || !source.startsWith('.') || !source.endsWith('.js')) return null;

      // Vite may hand us either separator depending on the plugin that produced
      // the id, so normalize before doing path math.
      const normalizedImporter = importer.replace(/\\/g, '/');
      const tsCandidate = resolvePath(dirname(normalizedImporter), `${source.slice(0, -3)}.ts`);

      return existsSync(tsCandidate) ? tsCandidate : null;
    },
  };
}
