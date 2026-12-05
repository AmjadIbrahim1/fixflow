import { nodeNextTsResolver } from '@fixflow/config/vitest/resolver';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [nodeNextTsResolver()],
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 180_000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts', 'src/server.ts', 'src/openapi/**'],
      /**
       * P12-T1: the service layer is the domain. The measured baseline is 90.6%
       * lines and 80.8% branches; 80 keeps the gate honest without making an
       * unrelated refactor fail on a single defensive branch.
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
