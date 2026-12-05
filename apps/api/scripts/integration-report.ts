import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Runs the API integration suite and prints how many tests each area owns
 * (P12-T2).
 *
 * "All green" is necessary but says nothing about *coverage of the surface*: a
 * module whose suite lost its file still shows a green run. The plan asks for a
 * count per module, so this wrapper runs Vitest's JSON reporter and groups the
 * assertions by the directory they exercise.
 */
interface VitestFileResult {
  name: string;
  assertionResults?: unknown[];
}

interface VitestJsonReport {
  testResults?: VitestFileResult[];
}

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const output = resolve(root, '.tmp/integration-results.json');

mkdirSync(dirname(output), { recursive: true });
rmSync(output, { force: true });

const run = spawnSync(
  process.execPath,
  [
    resolve(root, 'node_modules/vitest/vitest.mjs'),
    'run',
    'integration',
    '--reporter=json',
    `--outputFile=${output}`,
  ],
  { cwd: root, stdio: 'inherit' },
);

if (run.error) {
  process.stderr.write(`${run.error.message}\n`);
  process.exit(1);
}

if (run.status !== 0) {
  process.exit(run.status ?? 1);
}

const results = JSON.parse(readFileSync(output, 'utf8')) as VitestJsonReport;
const counts = new Map<string, number>();

for (const file of results.testResults ?? []) {
  const path = relative(root, file.name).replaceAll('\\', '/');
  const module = /^src\/modules\/([^/]+)\//.exec(path)?.[1];
  const area = module ?? /^src\/([^/]+)\//.exec(path)?.[1] ?? path.split('/')[0] ?? path;
  counts.set(area, (counts.get(area) ?? 0) + (file.assertionResults?.length ?? 0));
}

const rows = [...counts.entries()].sort(([a], [b]) => a.localeCompare(b));
const width = Math.max(...rows.map(([name]) => name.length), 5);

process.stdout.write('\n');
process.stdout.write(`${'module'.padEnd(width)}  tests\n`);
process.stdout.write(`${'-'.repeat(width)}  -----\n`);
for (const [name, count] of rows) {
  process.stdout.write(`${name.padEnd(width)}  ${String(count).padStart(5)}\n`);
}
process.stdout.write(`${'-'.repeat(width)}  -----\n`);
process.stdout.write(
  `${'total'.padEnd(width)}  ${String(rows.reduce((sum, [, count]) => sum + count, 0)).padStart(5)}\n`,
);

rmSync(output, { force: true });
