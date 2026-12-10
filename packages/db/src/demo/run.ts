/**
 * `no-console` is off for this file on purpose: it is a command-line entry point,
 * and stdout *is* its interface. The same justification the `src/seed` entry gives
 * each of its lines, stated once here because this command prints a summary table
 * rather than three lines.
 */
/* eslint-disable no-console -- a CLI is the one place stdout is the interface */

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createStorageDriver, resolveStorageRoot } from '@fixflow/shared/storage';
import { config as loadDotenv } from 'dotenv';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';

import * as schema from '../schema/index.js';

import {
  DEMO_ACCOUNT_PASSWORD,
  productionDemoSummary,
  purgeProductionDemo,
  seedProductionDemo,
  type DemoSeedSummary,
} from './index.js';

import type { Database } from '../tenant.js';
import type { StorageDriver } from '@fixflow/shared';

/**
 * `pnpm demo:seed` — the runnable half of the production demo (P14).
 *
 * Three commands on one entry point so the operator never wonders which script to
 * run, and so `--purge` is impossible to reach by accident (it needs the word).
 *
 * Safety, in order of how much damage it prevents:
 *
 *  1. `NODE_ENV=production` refuses unless `DEMO_SEED_ALLOW_PRODUCTION=true`, the
 *     same shape the original seed uses. A demo command that can be typed into the
 *     wrong shell is a demo command that will be.
 *  2. `--purge` deletes two slugs and nothing else, and the seed refuses a slug
 *     whose id is not the one it would have written.
 *  3. `MAIL_DRIVER` is never set here: this command does not send email. The worker
 *     delivers, and on a demo host it runs `none`.
 */

const here = dirname(fileURLToPath(import.meta.url));

function loadEnvironment(): void {
  // `src/demo` and `dist/demo` are both three directories below the workspace
  // root's `.env`, so the same relative walk works for `tsx` and for a build.
  loadDotenv({ path: join(here, '..', '..', '..', '..', '.env'), quiet: true });
}

function buildStorage(): StorageDriver | undefined {
  const driver = process.env['STORAGE_DRIVER'] ?? 'local';

  if (driver === 'r2') {
    const accountId = process.env['R2_ACCOUNT_ID'];
    const accessKeyId = process.env['R2_ACCESS_KEY_ID'];
    const secretAccessKey = process.env['R2_SECRET_ACCESS_KEY'];
    const bucket = process.env['R2_BUCKET'];
    if (!accountId || !accessKeyId || !secretAccessKey || !bucket) {
      console.warn(
        '[demo] STORAGE_DRIVER=r2 without all four R2 values: attachments will be skipped, not faked',
      );
      return undefined;
    }
    return createStorageDriver({
      driver: 'r2',
      accountId,
      accessKeyId,
      secretAccessKey,
      bucket,
    });
  }

  const secret = process.env['SESSION_SECRET'];
  if (!secret || secret.length < 16) {
    // Without a secret the local driver cannot sign a link, so an attachment would
    // be stored but unopenable. Better to skip than to ship a broken file.
    console.warn('[demo] SESSION_SECRET is missing: attachments will be skipped, not faked');
    return undefined;
  }

  return createStorageDriver({
    driver: 'local',
    root: resolveStorageRoot(process.env['STORAGE_LOCAL_DIR'] ?? './uploads', import.meta.url),
    secret,
    baseUrl: process.env['API_PUBLIC_URL'] ?? 'http://127.0.0.1:4000',
  });
}

function pad(value: string | number, width: number): string {
  return String(value).padEnd(width, ' ');
}

function printSeedSummary(summary: DemoSeedSummary): void {
  console.log('');
  console.log('Demo tenants');
  console.log('─'.repeat(78));
  for (const org of summary.organizations) {
    console.log(`${org.name}  (${org.slug})`);
    console.log(
      [
        `  members ${org.members}`,
        `roles ${org.roles}`,
        `sites ${org.properties}`,
        `requests ${org.requests}`,
        `work orders ${org.workOrders}`,
        `checklist ${org.checklistItems}`,
        `comments ${org.comments}`,
        `attachments ${org.attachments}`,
        `notifications ${org.notifications}`,
        `sla clocks ${org.slaInstances}`,
      ].join(' · '),
    );
  }

  console.log('');
  console.log('Accounts (one shared password)');
  console.log('─'.repeat(78));
  for (const account of summary.passwordAccounts) {
    console.log(`${pad(account.org, 28)} ${pad(account.email, 38)} ${account.role}`);
  }

  console.log('');
  console.log(`Password: ${DEMO_ACCOUNT_PASSWORD}`);
  if (summary.skippedAttachments) {
    console.log('');
    console.log(
      'Attachments were skipped: no usable storage driver. Rows were NOT created, so nothing',
    );
    console.log('points at a missing object. Re-run with STORAGE_DRIVER/SESSION_SECRET set.');
  }
  console.log('');
}

async function main(): Promise<void> {
  loadEnvironment();

  const command = process.argv.includes('--purge')
    ? 'purge'
    : process.argv.includes('--summary')
      ? 'summary'
      : 'seed';

  if (command === 'purge' && !process.argv.includes('--confirm')) {
    throw new Error('purge: pass --purge --confirm to delete the two demo tenants');
  }

  if (
    process.env['NODE_ENV'] === 'production' &&
    command !== 'summary' &&
    process.env['DEMO_SEED_ALLOW_PRODUCTION'] !== 'true'
  ) {
    throw new Error(
      'refusing to write demo data with NODE_ENV=production: set DEMO_SEED_ALLOW_PRODUCTION=true to override',
    );
  }

  const connectionString = process.env['DATABASE_URL'];
  if (!connectionString) throw new Error('DATABASE_URL is required to run the demo seed');

  const pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 15_000 });
  const db: Database = drizzle(pool, { schema });

  try {
    if (command === 'purge') {
      const result = await purgeProductionDemo(db);
      console.log(
        result.purged.length === 0
          ? '[demo] nothing to purge'
          : `[demo] purged ${result.purged.join(', ')}`,
      );
      return;
    }

    if (command === 'summary') {
      const summary = await productionDemoSummary(db);
      console.log(JSON.stringify(summary, null, 2));
      return;
    }

    const anchor = process.env['DEMO_SEED_AT'];
    const summary = await seedProductionDemo(db, {
      ...(anchor === undefined || anchor === '' ? {} : { anchor: new Date(anchor) }),
      ...((): { storage?: StorageDriver } => {
        const storage = buildStorage();
        return storage === undefined ? {} : { storage };
      })(),
      log: (message, meta) => console.log(`[demo] ${message}`, meta ?? ''),
    });

    printSeedSummary(summary);
  } finally {
    await pool.end();
  }
}

await main();
