import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import importX from 'eslint-plugin-import-x';
import unusedImports from 'eslint-plugin-unused-imports';
import tseslint from 'typescript-eslint';

/** Shared rules for every package in the workspace. */
const sharedRules = {
  'no-console': ['warn', { allow: ['warn', 'error'] }],
  eqeqeq: ['error', 'smart'],
  'prefer-const': 'error',
  'no-var': 'error',
  'unused-imports/no-unused-imports': 'error',
  'unused-imports/no-unused-vars': [
    'error',
    { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
  ],
  'import-x/order': [
    'error',
    {
      groups: ['builtin', 'external', 'internal', 'parent', 'sibling', 'index', 'type'],
      'newlines-between': 'always',
      alphabetize: { order: 'asc', caseInsensitive: true },
    },
  ],
  'import-x/no-duplicates': 'error',
};

/**
 * Lint config for packages containing TypeScript sources.
 *
 * `typeAware` turns on the TS project service, which enables the rules that
 * need type information. Plain-JS-only packages (like this one) set it off so
 * ESLint does not look for a tsconfig that does not exist.
 *
 * @param {{ tsconfigRootDir?: string, typeAware?: boolean, ignores?: string[] }} [options]
 * @returns {import('typescript-eslint').ConfigArray}
 */
export function nodeConfig(options = {}) {
  const { tsconfigRootDir, typeAware = true, ignores = [] } = options;

  return tseslint.config(
    {
      ignores: [
        'dist/**',
        'coverage/**',
        'node_modules/**',
        '**/*.d.ts',
        '*.config.mjs',
        ...ignores,
      ],
    },
    js.configs.recommended,
    ...tseslint.configs.recommended,
    {
      plugins: { 'import-x': importX, 'unused-imports': unusedImports },
      languageOptions: {
        ...(typeAware
          ? {
              parserOptions: {
                projectService: true,
                ...(tsconfigRootDir ? { tsconfigRootDir } : {}),
              },
            }
          : {}),
      },
      rules: {
        ...sharedRules,
        '@typescript-eslint/no-unused-vars': 'off',
        '@typescript-eslint/consistent-type-imports': [
          'error',
          { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
        ],
        ...(typeAware
          ? {
              '@typescript-eslint/no-floating-promises': 'error',
              '@typescript-eslint/no-misused-promises': 'error',
            }
          : {}),
        '@typescript-eslint/require-await': 'off',
      },
    },
    prettier,
  );
}

/**
 * Lint config for React apps.
 * @param {{ tsconfigRootDir?: string, typeAware?: boolean, ignores?: string[] }} [options]
 * @returns {import('typescript-eslint').ConfigArray}
 */
export function reactConfig(options = {}) {
  return tseslint.config(...nodeConfig(options), {
    rules: {
      // Interaction logic belongs in event handlers; derived state is computed
      // during render. See vercel-agent-skills react-best-practices.
      'react-hooks/exhaustive-deps': 'off',
    },
  });
}

/**
 * Library packages: no console noise, stricter public API.
 * @param {{ tsconfigRootDir?: string, typeAware?: boolean, ignores?: string[] }} [options]
 * @returns {import('typescript-eslint').ConfigArray}
 */
export function libConfig(options = {}) {
  return tseslint.config(...nodeConfig(options), {
    rules: {
      'no-console': 'error',
    },
  });
}
