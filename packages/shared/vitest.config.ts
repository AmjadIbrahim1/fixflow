import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts', 'src/**/index.ts'],
      /**
       * P12-T1: the shared package is where the domain rules live, so a green
       * suite that never executes half of them is not a quality gate. Statements
       * and branches are the two the plan names; functions and lines are held to
       * the same floor so a refactor cannot hide behind the other two.
       */
      thresholds: {
        statements: 80,
        branches: 80,
        functions: 80,
        lines: 80,
      },
    },
  },
});
