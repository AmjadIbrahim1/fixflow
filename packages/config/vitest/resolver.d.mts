/**
 * Type surface for the shared Vitest resolver plugin.
 *
 * The implementation is plain `.mjs` so it can be loaded by tooling that does
 * not run TypeScript (Vitest's config loader included). This declaration gives
 * consuming tsconfigs a typed import.
 */
export interface NodeNextTsResolverPlugin {
  name: string;
  enforce: 'pre';
  resolveId(source: string, importer: string | undefined): string | null;
}

export declare function nodeNextTsResolver(): NodeNextTsResolverPlugin;
