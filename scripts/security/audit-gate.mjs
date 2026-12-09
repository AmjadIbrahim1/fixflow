#!/usr/bin/env node
/**
 * Dependency-audit gate (P13-T18, F3 of the final audit).
 *
 * `pnpm audit` exits 1 for any advisory, which makes it unusable as a CI gate
 * in a repository that necessarily carries some accepted risk. This script
 * turns it into a decision: every high or critical production advisory must be
 * named in `audit-exceptions.json` with a reason and a review date, or the gate
 * fails. An expired exception fails too, so "accepted" cannot become "forgotten".
 *
 *   node scripts/security/audit-gate.mjs [--level=high]
 *
 * The default level is high: a low or moderate advisory is reported but does
 * not block, because the exception list would otherwise need an entry for
 * every build-time transitive dependency.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..');
const EXCEPTIONS = resolve(HERE, 'audit-exceptions.json');
const LEVELS = { low: 1, moderate: 2, high: 3, critical: 4 };

const requested = process.argv.find((argument) => argument.startsWith('--level='))?.split('=')[1];
const level = requested ?? 'high';
if (!(level in LEVELS)) {
  console.error(`audit-gate: unknown level "${level}" (low|moderate|high|critical)`);
  process.exit(2);
}

const command = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
const audit = spawnSync(command, ['audit', '--prod', '--json'], {
  cwd: REPO,
  encoding: 'utf8',
  shell: process.platform === 'win32',
});

let report;
try {
  report = JSON.parse(audit.stdout);
} catch {
  // Fail closed: a registry outage is not evidence that the tree is clean.
  console.error('audit-gate: `pnpm audit --prod --json` did not return JSON.');
  console.error((audit.stderr || audit.stdout || '').trim().slice(0, 2000));
  process.exit(1);
}

const advisories = Object.entries(report.advisories ?? {});
const blocking = advisories.filter(
  ([, advisory]) => (LEVELS[advisory.severity] ?? 0) >= LEVELS[level],
);
const tolerated = advisories.filter(
  ([, advisory]) => (LEVELS[advisory.severity] ?? 0) < LEVELS[level],
);

const exceptionList = JSON.parse(readFileSync(EXCEPTIONS, 'utf8')).advisories;
const exceptions = new Map(exceptionList.map((entry) => [String(entry.id), entry]));

const failures = [];
const accepted = [];

for (const [id, advisory] of blocking) {
  const exception = exceptions.get(String(id));
  const label = `${advisory.severity} ${advisory.module_name} (${id})`;
  if (exception === undefined) {
    failures.push(`${label} is not covered by scripts/security/audit-exceptions.json`);
    continue;
  }
  if (exception.module !== advisory.module_name) {
    failures.push(`${label}: the exception names "${exception.module}" instead of this module`);
    continue;
  }
  const reviewBy = Date.parse(`${exception.reviewBy}T23:59:59Z`);
  if (!Number.isFinite(reviewBy)) {
    failures.push(`${label}: "reviewBy" is not a YYYY-MM-DD date`);
    continue;
  }
  if (Date.now() > reviewBy) {
    failures.push(`${label}: the exception expired on ${exception.reviewBy} — fix or re-review it`);
    continue;
  }
  accepted.push({ label, exception });
}

// A stale entry is not a failure, but it is noise that hides the next real one:
// patching a dependency should be followed by deleting its exception.
const activeIds = new Set(blocking.map(([id]) => String(id)));
const stale = exceptionList.filter((entry) => !activeIds.has(String(entry.id)));

console.log(
  `audit-gate: ${advisories.length} production advisor${advisories.length === 1 ? 'y' : 'ies'}, level=${level}`,
);
for (const [id, advisory] of blocking) {
  const exception = exceptions.get(String(id));
  const status = exception === undefined ? 'BLOCKING' : 'accepted';
  console.log(
    `  ${status.padEnd(9)} ${advisory.severity.padEnd(9)} ${advisory.module_name.padEnd(22)} ${id}  ${advisory.title}`,
  );
  if (exception !== undefined) {
    console.log(`            reason: ${exception.reason}`);
    console.log(`            upgrade: ${exception.upgrade}; review by ${exception.reviewBy}`);
  }
}
for (const [, advisory] of tolerated) {
  console.log(
    `  tolerated ${advisory.severity.padEnd(9)} ${advisory.module_name.padEnd(22)} ${advisory.title}`,
  );
}
for (const entry of stale) {
  console.warn(
    `  stale exception ${entry.id} (${entry.module}) no longer matches an advisory; delete the entry`,
  );
}

if (failures.length > 0) {
  console.error('');
  for (const failure of failures) console.error(`audit-gate: ${failure}`);
  process.exit(1);
}

console.log(
  `audit-gate: passed — ${accepted.length} accepted, ${tolerated.length} tolerated, ${failures.length} blocking`,
);
