import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { config as loadDotenv } from 'dotenv';
import { defineConfig } from 'drizzle-kit';

// drizzle-kit runs with this package as its cwd, so the workspace `.env` two
// levels up is not on its search path. Without this, `pnpm generate` only worked
// in a shell where DATABASE_URL had been exported by hand — a footgun that reads
// as "the schema is broken" rather than "the variable is missing".
loadDotenv({
  path: join(dirname(fileURLToPath(import.meta.url)), '..', '..', '.env'),
  quiet: true,
});

const databaseUrl = process.env['DATABASE_URL'];

if (!databaseUrl) {
  throw new Error('DATABASE_URL is required to run drizzle-kit');
}

export default defineConfig({
  // drizzle-kit loads schema modules through a CJS require hook that cannot
  // resolve our NodeNext `.js`-suffixed relative imports against `.ts`
  // sources, so it points at the compiled output instead. `generate` builds
  // first for this reason; the source imports stay correct for tsc and Node.
  schema: './dist/schema/drizzle-schema.js',
  out: './drizzle',
  dialect: 'postgresql',
  dbCredentials: { url: databaseUrl },
  verbose: true,
  strict: true,
});
