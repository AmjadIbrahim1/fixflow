import { libConfig } from '@fixflow/config/eslint/lib';

export default libConfig({
  tsconfigRootDir: import.meta.dirname,
  ignores: ['src/schema/drizzle-schema.ts'],
});
