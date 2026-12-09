import { reactConfig } from '@fixflow/config/eslint/react';

export default reactConfig({
  tsconfigRootDir: import.meta.dirname,
  // The prerender script is executed by node during the build; it is bundled by
  // nothing and typechecked by nothing. Linting it through the type-aware project
  // would mean a second tsconfig for one file. `seo/plugin.ts` is typechecked and
  // linted (it is in tsconfig include).
  //
  // `public/theme-init.js` is a classic script copied verbatim into the build and
  // loaded before the bundle (P13-T18). It must stay outside the module graph, so
  // it is not in tsconfig either; the security-headers test asserts its presence
  // and the absence of inline scripts.
  ignores: ['seo/prerender.mjs', 'public/theme-init.js'],
});
