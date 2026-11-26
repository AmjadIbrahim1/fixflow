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
    },
  },
});
