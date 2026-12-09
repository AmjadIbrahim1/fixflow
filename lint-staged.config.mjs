import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import prettier from 'prettier';

/**
 * Lint-staged: file-scoped checks on commit.
 *
 * ESLint is installed per workspace package (isolated node linker), so there is
 * no root `eslint` binary for lint-staged to call with an absolute file path.
 * Instead of disabling the gate, run each package's own lint over its own files
 * and let the workspace do the filtering.
 *
 * ## Why the formatter returns several commands
 *
 * A glob task's return value becomes a shell command with every staged path
 * appended. On Windows that goes through `cmd.exe`, which caps a command line at
 * 8,191 characters, and a real commit stages hundreds of files — commit `2333e5d`
 * staged enough markdown and JSON that the hook died with **"The command line is
 * too long"**. The gate was not failing on a file; it was failing on a count, and
 * the only escape was `--no-verify`, which disables the gate entirely.
 *
 * So the task now returns an array of commands whose paths are split by a
 * character budget rather than a file count: every spawn stays far below the
 * platform limit even when each path is long, lint-staged runs them in order, and
 * the first non-zero exit still rejects the commit with prettier's own output.
 *
 * The check itself is unchanged: the same files, the same formatter, the same
 * `--write`, the same `.prettierignore`.
 */

const here = dirname(fileURLToPath(import.meta.url));
const prettierBin = join(here, 'node_modules', 'prettier', 'bin', 'prettier.cjs');

/**
 * Characters of staged paths one command may carry.
 *
 * 3,000 leaves room for the interpreter, the binary path and the flags inside a
 * limit of 8,191, so a 2,000-file commit becomes dozens of short commands instead
 * of one impossible one. It is a size, not a count, because one long path costs
 * more than three short ones.
 */
const COMMAND_BUDGET = 3_000;

/**
 * Wraps a path for the parser lint-staged actually uses.
 *
 * `string-argv` (the parser behind lint-staged) closes a quoted token on any
 * quote character and has no backslash-escape handling, so a filename containing
 * `"` cannot be made safe by escaping it. Reject those names instead: they are
 * illegal on Windows and a commit must not turn one into extra prettier argv.
 */
function quote(value) {
  if (/[\u0000-\u001f\u007f"'`]/u.test(value) || value.startsWith('-')) {
    throw new Error(
      `lint-staged: refusing a staged path that cannot be passed safely to prettier: ${JSON.stringify(value)}`,
    );
  }
  return `"${value}"`;
}

/**
 * Formats the staged files in as few commands as the budget allows.
 *
 * `.prettierignore` is applied here rather than left to the CLI: a path passed
 * explicitly is formatted even when the ignore file names it, so a commit that
 * touched the vendored `.agents/skills/**` (byte-identical to upstream) would
 * reformat third-party source. `getFileInfo` is the same resolver `prettier
 * --check` uses for the repository-wide gate, so hook and gate agree on what is
 * ignored.
 *
 * `--ignore-unknown` is deliberately absent: every glob that reaches this task
 * names a type prettier parses, so a file it cannot parse should fail the commit
 * rather than pass silently.
 */
async function formatStagedCommands(files) {
  const checked = await Promise.all(
    files.map(async (file) => ({
      file,
      ignored: (
        await prettier.getFileInfo(file, { ignorePath: '.prettierignore', withNodeModules: true })
      ).ignored,
    })),
  );

  const writable = checked.filter((entry) => !entry.ignored).map((entry) => entry.file);
  if (writable.length === 0) return [];

  const commands = [];
  let batch = [];
  let length = 0;

  const flush = () => {
    if (batch.length === 0) return;
    commands.push(
      [quote(process.execPath), quote(prettierBin), '--write', ...batch.map(quote)].join(' '),
    );
    batch = [];
    length = 0;
  };

  for (const file of writable) {
    const cost = file.length + 3;
    if (batch.length > 0 && length + cost > COMMAND_BUDGET) flush();
    batch.push(file);
    length += cost;
  }
  flush();

  return commands;
}

export default {
  // `js` and `mjs` join the formatter because `pnpm format` already covers them:
  // a root script or a config edited by hand used to slip past the hook and only
  // fail in CI. `.prettierignore` still excludes the vendored skills and the map.
  '*.{js,mjs,json,md,yml,yaml,css}': formatStagedCommands,
  'apps/**/*.{ts,tsx}': () => 'pnpm -r --filter "./apps/**" lint',
  'packages/**/*.{ts,tsx}': () => 'pnpm -r --filter "./packages/**" lint',
};
