# Remediation of the final audit (P13-T18)

The [final audit](./FINAL-AUDIT.md) returned **CONDITIONAL**: no Critical or High
risk was reachable in production application code, but four deploy/process
conditions and one deployment fact had to be closed before a reviewer could call
it **READY FOR REVIEW**. This file records what closed each one, with the
evidence that it did. The audit itself is untouched — it is the record of what
was true on 2026-12-07.

| #   | Condition                                               | Status                                        | Evidence |
| --- | ------------------------------------------------------- | --------------------------------------------- | -------- |
| F1  | Source maps published with original TypeScript          | **Closed**                                    | §1       |
| F2  | No CSP/HSTS/XFO/Referrer-Policy on the web origin       | **Closed**                                    | §2       |
| F3  | No dependency audit, Dependabot or pinned actions       | **Closed**                                    | §3       |
| F4  | No backup/PITR runbook or restore drill                 | **Closed**                                    | §4       |
| F8  | `fixflow_discovery` attributes unverified in production | **Closed in code; one console check remains** | §5       |

## 1. F1 — source maps

`apps/web/vite.config.ts` now asks `sourceMapsEnabled()`
(`apps/web/build/sourcemap-policy.ts`), which is `true` only for
`SOURCE_MAPS=true`; the default build emits none. The nginx image returns 404
for any `*.map` path even if a release is built with maps, and
`apps/web/test/security-headers.test.ts` asserts both the default and the nginx
rule.

Measured: a production build with the default environment wrote **0 `.map`
files** (previously 65 files / 7.7 MB). `SOURCE_MAPS=true` exists for a
source-map upload to Sentry, and those artifacts are not part of the release
image.

## 2. F2 — security headers

One policy, three copies, one test:

- `vercel.json` — a `/(.*)` headers rule with CSP, HSTS, `X-Content-Type-Options`,
  `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`.
- `infrastructure/docker/nginx.conf.template` — the same set in all three
  header-declaring blocks (`server`, `/assets/`, `= /index.html`), because nginx
  drops inherited `add_header` when a location declares its own.
- `apps/web/test/security-headers.test.ts` — compares the copies, parses the CSP
  directives, and fails if `vercel.json` or a block drifts.

The CSP is `script-src 'self'` with no `'unsafe-inline'`. That only works because
the pre-paint theme script moved out of `index.html` into
`apps/web/public/theme-init.js` (~1.6 KB, still runs before first paint). `style-src`
keeps `'unsafe-inline'`: the design system sets CSS custom properties inline, and
a nonce pipeline for styles is not worth its cost here. `upgrade-insecure-requests`
is deliberately absent — it breaks the local HTTP stack — and HSTS already
covers a real domain.

The nginx image also refuses `*.map` (F1) and keeps `Cache-Control: no-store` on
the shell.

## 3. F3 — supply chain

- `scripts/security/audit-gate.mjs` runs `pnpm audit --prod --json`, fails on any
  high/critical advisory without an entry in `scripts/security/audit-exceptions.json`,
  and fails on an expired entry. Two are recorded with their reasons and a
  2027-03-31 review date: `drizzle-orm` 0.38.4 (the fix is a 0.45 major that
  rewrites the query builder) and `zod` 3.x (the fix is v4; the app's schemas are
  written against v3).
- CI gained an `audit` job (`.github/workflows/ci.yml`) that runs the gate at
  `--level=high` before e2e. Locally the gate exits **0** with those two accepted
  high advisories and one low (`minimatch`) below the threshold.
- `ws` is forced to 8.23.1 through a `pnpm.overrides` entry, and `i18next` moved
  to 26.7.2 (web suite re-run: 329 tests / 49 files).
- `.github/dependabot.yml` opens grouped weekly PRs for npm (production and
  development separately, excluding zod majors until the v4 migration is planned)
  and for GitHub Actions.
- Every `uses:` in `ci.yml` and `release.yml` is pinned to a commit SHA with the
  version in a trailing comment; Dependabot updates the SHA and the comment.

## 4. F4 — recovery

[`docs/deployment/backup-and-restore.md`](../deployment/backup-and-restore.md)
now documents RPO/RTO, how to confirm Neon PITR, the nightly dump, both restore
shapes (same cluster and fresh branch), the verification queries and the
90-day re-drill.

The drill itself ran on 2026-12-09 against local PostgreSQL 16: dump 389 792 B,
restore **2.70 s**, identical counts on all six tracked tables, 42 tables /
39 policies / 36 forced-RLS tables, and **0** cross-tenant rows visible to
`fixflow_app` on the restored copy.

**It caught a real defect.** The first restore failed because `pg_restore` runs
with an empty `search_path` and `normalize_arabic()` called `unaccent()`
unqualified; creating the generated column inlined the function and lost
`maintenance_requests` plus 28 dependent objects. The function now calls
`public.unaccent(...)` (`packages/db/sql/search.sql`), and the re-run restored
every object with no warnings. A backup that has never been restored would have
produced exactly this failure on the worst day.

## 5. F8 — the discovery role

`fixflow_discovery` is `LOGIN BYPASSRLS` when `DISCOVERY_ROLE_PASSWORD` is set
(the role SQL is covered by 22 Testcontainers tests), and it holds `SELECT` on
exactly five tables: `organizations`, `work_orders`, `work_order_assignments`,
`maintenance_requests`, `sla_instances`. Local development has no password, so
the role is `NOLOGIN` there — which is why the audit saw `rolbypassrls = f` and
correctly refused to conclude anything about production.

The functional risk was worse than the audit could see: with `FORCE ROW LEVEL
SECURITY`, a discovery connection without `BYPASSRLS` does not error, it returns
**no rows**, so every sweep would report success while doing nothing. The worker
now checks the live connection at startup (`apps/worker/src/discovery-role.ts`,
`packages/db/src/role-inspection.ts`) and refuses to boot with a message that
names `DATABASE_URL_DISCOVERY`. Proven live: starting the worker with the
`fixflow_app` connection string exits with that message; with the owner
connection it logs `discovery role verified` and starts.

The remaining action is a console fact: production must set
`DATABASE_URL_DISCOVERY` to a role whose attributes are `LOGIN`, `NOBYPASSRLS=f`,
`SUPERUSER=f`. The exact query and expected rows are check 7 of
[`production-demo.md`](../deployment/production-demo.md) §9, and the worker's
boot log is the second witness.

## 6. What is still not verified here

- Neon history retention and a restore on the hosted project (console/PITR
  action; the runbook is the script).
- The deployed role attributes (the check is written; the deployment is not).
- Response headers from the real Vercel and Render origins. `vercel.json` is
  applied by the platform, and the tests prove the file, not the edge.
- A paid-model DAST re-run; the audit's DAST scope note still applies.
