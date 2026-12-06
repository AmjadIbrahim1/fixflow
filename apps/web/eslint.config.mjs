import { reactConfig } from '@fixflow/config/eslint/react';

export default reactConfig({
  tsconfigRootDir: import.meta.dirname,
  // The prerender script is executed by node during the build; it is bundled by
  // nothing and typechecked by nothing. Linting it through the type-aware project
  // would mean a second tsconfig for one file. `seo/plugin.ts` is typechecked and
  // linted (it is in tsconfig include).
  ignores: ['seo/prerender.mjs'],
});
