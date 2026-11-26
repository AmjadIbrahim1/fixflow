/** Conventional Commits enforcement for commit messages. */
export default {
  extends: ['@commitlint/config-conventional'],
  rules: {
    'header-max-length': [2, 'always', 100],
    'body-max-line-length': [0, 'always'],
    'scope-enum': [
      2,
      'always',
      [
        'web',
        'api',
        'worker',
        'db',
        'shared',
        'contracts',
        'config',
        'infra',
        'ci',
        'docs',
        'e2e',
        'deps',
        'repo',
      ],
    ],
  },
};
