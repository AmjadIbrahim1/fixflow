// Entry point consumed by drizzle-kit only: `drizzle.config.ts` points at the
// compiled copy of this file, because drizzle-kit's CJS require hook cannot
// resolve NodeNext `.js` specifiers against `.ts` sources.
//
// It re-exports the runtime schema instead of listing tables a second time. Two
// hand-maintained lists of the same exports drift — the second one is forgotten
// exactly when a table is added, and the symptom is a migration that silently
// omits it. Should the migration surface ever need to diverge from the runtime
// one, this file is where that decision gets made and explained.
export * from './index.js';
