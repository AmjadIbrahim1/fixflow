/**
 * Lint-staged: file-scoped checks on commit.
 *
 * ESLint is installed per workspace package (isolated node linker), so there is
 * no root `eslint` binary for lint-staged to call with an absolute file path.
 * Instead of disabling the gate, run each package's own lint over its own files
 * and let the workspace do the filtering.
 */
export default {
  '*.{json,md,yml,yaml,css}': ['prettier --write'],
  'apps/**/*.{ts,tsx}': () => 'pnpm -r --filter "./apps/**" lint',
  'packages/**/*.{ts,tsx}': () => 'pnpm -r --filter "./packages/**" lint',
};
