/** Lint-staged: fast, file-scoped checks on commit. */
export default {
  '*.{ts,tsx}': ['eslint --fix --max-warnings 0', 'prettier --write'],
  '*.{json,md,yml,yaml,css}': ['prettier --write'],
};
