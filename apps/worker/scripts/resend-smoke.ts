import { Resend } from 'resend';

import { createMailDriver } from '../src/mail/index.js';

/**
 * Provider smoke test.
 *
 * Answers the question a unit test cannot: *does this key, this sender and this
 * domain actually work from this machine?* It sends one message through the
 * **same** driver the worker uses — including the development redirect — so a
 * successful run proves the wiring and not just the SDK in isolation.
 *
 * It never sends to a real recipient outside production: outside production the
 * driver redirects to `DEV_TEST_EMAIL`, and in production it refuses to run at
 * all unless `MAIL_SMOKE_TO` is given explicitly.
 *
 * Usage: `pnpm -C apps/worker mail:smoke`
 */

// Node 22 loads a `.env` file itself; the worker has no `dotenv` dependency and
// this script must not add one just to read four variables.
for (const file of ['.env', '../../.env']) {
  try {
    process.loadEnvFile(file);
  } catch {
    // Neither file is mandatory: production sets real environment variables.
  }
}

const nodeEnv = process.env['NODE_ENV'] ?? 'development';
const apiKey = process.env['RESEND_API_KEY'] ?? '';
const from = process.env['MAIL_FROM'] ?? 'FixFlow Dev <onboarding@resend.dev>';
const devTestEmail = process.env['DEV_TEST_EMAIL'] ?? '';

if (apiKey === '') {
  throw new Error('RESEND_API_KEY is empty: put it in .env (never in git)');
}

const target = nodeEnv === 'production' ? (process.env['MAIL_SMOKE_TO'] ?? '') : devTestEmail;
if (nodeEnv === 'production' && target === '') {
  throw new Error('refusing a production smoke test without MAIL_SMOKE_TO');
}

const driver = createMailDriver({
  driver: 'resend',
  from,
  smtp: { host: '127.0.0.1', port: 1025 },
  resendApiKey: apiKey,
  environment: nodeEnv,
  ...(devTestEmail === '' ? {} : { devTestEmail }),
});

await driver.send({
  to: target === '' ? 'smoke@example.test' : target,
  subject: 'FixFlow — mail smoke test',
  text: 'If you can read this, the Resend key, the sender address and the redirect are configured correctly.',
  html: '<p>If you can read this, the <strong>Resend key</strong>, the sender address and the redirect are configured correctly.</p>',
});

// eslint-disable-next-line no-console -- a CLI is the one place stdout is the interface
console.log(
  `accepted by Resend · from=${from} · delivered-to=${target === '' ? 'real recipient' : target} · environment=${nodeEnv}`,
);

// A sanity check that the key itself is recognised by the API, independent of
// the send above; a restricted key may refuse this and that is not a failure.
const { error } = await new Resend(apiKey).domains.list();
// eslint-disable-next-line no-console
console.log(
  error === null
    ? 'key can list domains'
    : `key cannot list domains (${error.name}) — fine for a sending-only key`,
);
