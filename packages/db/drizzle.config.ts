import { defineConfig } from 'drizzle-kit';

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
