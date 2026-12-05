# Continuous integration

The single workflow is [`.github/workflows/ci.yml`](../.github/workflows/ci.yml). It runs on every
push to `main` or `master` and on every pull request; a newer push cancels the previous run for the
same ref.

## Jobs and required checks

Mark **all five** job names as required status checks in the repository's branch protection (or
ruleset) for `main`. The workflow is green end-to-end on
[run 47525377385](https://github.com/AmjadIbrahim1/fixflow/actions/runs/47525377385).

| Required check name                          | What it proves                                                                | Run it locally                                                                                      |
| -------------------------------------------- | ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `Quality · format, lint, typecheck, unit`    | Prettier, ESLint, TypeScript, and the whole Vitest suite with the 80% floor   | `pnpm format:check && pnpm -r lint && pnpm -r typecheck && pnpm generate:api && pnpm test:coverage` |
| `Integration · Postgres + Redis`             | The API integration suite and its per-module count, against migrated services | `pnpm infra:up && pnpm db:migrate && pnpm -C apps/api test:integration:report`                      |
| `Build · all packages and apps`              | Every workspace package and app compiles/emits                                | `pnpm -r build`                                                                                     |
| `Knip · unused files, exports, dependencies` | No dead files, exports, types, or install-only dependencies                   | `pnpm knip`                                                                                         |
| `E2E · seeded Chromium smoke`                | The seven browser journeys, against a real seeded stack                       | see below                                                                                           |

The quality job uploads every package's coverage report as the `coverage` artifact. The E2E job
uploads the Playwright trace, screenshots, and report as `playwright-artifacts` when it fails, and
prints the API/worker/web logs in the job output.

`pnpm generate:api` is a required step of the quality job, not an optional pre-step:
`apps/api/openapi.json` is git-ignored, and `src/openapi/document.test.ts` deliberately reads the
written file instead of regenerating it. Without that step a clean checkout fails five document
tests — exactly what the first hosted run found on 2026-12-05.

## E2E job

The job starts disposable `postgres:17-alpine`, `redis:7-alpine`, and Mailpit service containers,
runs `pnpm db:migrate` (which also creates the unprivileged `fixflow_app` role from
`APP_ROLE_PASSWORD`), then `pnpm db:seed`. It starts the API, worker, and Vite dev server in the
background, waits for `/health/ready` and the web root, and runs `pnpm e2e`. There is no
`E2E_ENABLED` repository variable to set: the suite is part of the required checks.

To reproduce the same run on a workstation:

```bash
pnpm infra:up
pnpm install
pnpm -r build
pnpm db:migrate
pnpm db:seed
pnpm -C apps/api dev      # terminal 1, :4000
pnpm -C apps/worker dev   # terminal 2
pnpm -C apps/web dev      # terminal 3, :5173
pnpm e2e
```

`pnpm db:seed` is idempotent, so repeating it is safe. The E2E global setup waits for the stack,
proves the demo tenant is present, and saves one browser session per role; a repeated run costs no
extra login attempts.

## Knip configuration

`knip.json` records the two intentional exceptions:

- `packages/db/src/schema/drizzle-schema.ts` is an **entry** file: `drizzle.config.ts` names its
  compiled copy, so no TypeScript module imports the source. Without the entry, knip would report the
  schema aggregator as a dead file.
- `packages/shared/src/reminders.ts` is listed under `ignoreIssues.duplicates`: its window constants
  are also re-exported from the package barrel (`src/index.ts`), which is the intended public surface,
  and knip's duplicate-export heuristic cannot tell a barrel re-export from a genuine collision.

Every other finding is fixed in source, not suppressed.

## Notes

- The workflow does **not** deploy. Publishing images and deployment live in Phase 13.
- `pnpm install --frozen-lockfile` means a dependency change must land together with the updated
  `pnpm-lock.yaml`.
- The integration job deliberately migrates a **service** database with only the product's own
  migrations. The unit job still runs the Testcontainers-based suites, so both the throwaway and the
  migrated-database paths are exercised.
