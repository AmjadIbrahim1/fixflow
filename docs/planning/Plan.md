# FixFlow — Master Implementation Plan

> **ملخص عربي سريع:** الخطة مقسّمة إلى 14 مرحلة متتابعة (P0 → P13). كل مرحلة فيها مهام مرقّمة (P0-T1…) بملفاتها واختباراتها وأمر التحقق منها وشرط الخروج. لا نبدأ مرحلة قبل تنفيذ شرط خروج المرحلة السابقة والتحقق منه بالأدلة. كل مهمة تُنفّذ بـ TDD (اختبار يفشل → كود → اختبار ينجح → commit) وتُسجّل في `project.md`. الشريحة الرأسية (تسجيل دخول → طلب صيانة → إسناد → فني → إغلاق) تكتمل في نهاية P6، وكل ما بعدها تعميق وتوسيع.

**Goal:** Build FixFlow — a multi-tenant maintenance & service-management SaaS for the Egyptian market — as a production-style portfolio application: React + Express 5 + PostgreSQL with RLS, Arabic-first UI, SLA engine, background jobs, realtime, and a deployed demo.

**Architecture:** pnpm-workspace modular monolith. `apps/api` (Express 5, ESM), `apps/worker` (BullMQ), `apps/web` (React + Vite). Shared `packages/contracts` (Zod schemas → OpenAPI), `packages/db` (Drizzle schema + migrations + tenant transaction wrapper), `packages/shared` (errors, UUIDv7, permissions catalog), `packages/config` (TS/ESLint presets). Shared-schema multi-tenancy with `tenant_id` + forced PostgreSQL RLS, tenant context resolved only from the server-side session.

**Tech stack:** React 19 · Vite · TypeScript · React Router · Tailwind · shadcn/ui + Radix · TanStack Query · Zustand · React Hook Form + Zod · i18next · Recharts · TanStack Table · date-fns · Express 5 · Drizzle ORM + `pg` · PostgreSQL 17+ · Redis · BullMQ · Socket.IO · Argon2 · Pino · zod-to-openapi + Swagger UI · Vitest + Supertest + Testcontainers + Testing Library + Playwright · Docker Compose · GitHub Actions.

**Specs (binding, read before any phase):**

- `floor plan.md` — product + architecture blueprint
- `understand project.en.md` — 100 recorded product decisions
- `edgeCases.md` — 100 edge-case rulings and open parameters

**Skill packages available in-repo:** `superpowers/` (process: TDD, planning, review, verification), `floorplan/` (architecture map generation), `vercel-agent-skills/` (React performance, composition patterns, UI guidelines), `anthropics-skills/` (frontend-design, webapp-testing).

---

## 0. Settled Decisions

### 0.1 Decisions confirmed by the owner

| ID  | Decision       | Choice                                                                                                                                                        |
| --- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | API style      | **REST + OpenAPI** (`/api/v1`, Zod → OpenAPI, Swagger UI, generated TS client). No tRPC.                                                                      |
| D2  | Authentication | **Server-side sessions in Redis**, opaque session id in `HttpOnly` cookie. No JWT, no `refresh_tokens` table, no `jose`.                                      |
| D5  | State & forms  | **TanStack Query** (server state) + **Zustand** (small client state) + **React Hook Form + Zod**. No Redux.                                                   |
| D4  | Billing        | **Last phase.** EGP-only internal invoices, `numeric(12,2)`, `currency` column defaulted `'EGP'`. No Stripe integration in MVP; gateway documented as a stub. |

### 0.2 Rulings I make from the spec docs (change them only by explicit instruction)

> **Reference notation:** `E-n` is a ruling in `edgeCases.md`; `U-n` is an answer in
> `understand project.en.md`. The two files number their items 1–100 independently, so a
> bare `Qn` in this table means **E-n** unless the cell says otherwise.

| ID  | Question                | Ruling                                                                                                                                                                                                                                                                                                                                                                         | Source                                                                                                                     |
| --- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| R1  | Users per org           | Schema supports multi-membership (`organization_members`); the MVP enforces **one active membership per user** in the service layer only. No org switcher.                                                                                                                                                                                                                     | D3                                                                                                                         |
| R2  | Registration path       | Open registration for residents → **find organization by name → join request → manager approval**. Pending users see a pending screen only. Stale pending auto-expiry: **14 days**.                                                                                                                                                                                            | Edge Q9, Q10                                                                                                               |
| R3  | Soft delete             | **Business entities only** (organizations, properties, buildings, units, categories, requests, work orders, assets, vendors, attachments, roles). Never on logs, tokens, join tables, sessions. Partial unique indexes use `WHERE deleted_at IS NULL`.                                                                                                                         | D6                                                                                                                         |
| R4  | Priority                | Category carries a **default priority suggestion**; manager confirms/overrides. SLA is computed from the **final stored priority**.                                                                                                                                                                                                                                            | D7 / Q27                                                                                                                   |
| R5  | "Team" on a work order  | No `teams` table in MVP. A team is **multiple `work_order_assignments` rows** with `role ∈ {lead, helper}`. Team-lead alerts target the `lead` assignment.                                                                                                                                                                                                                     | D7 / Edge Q53                                                                                                              |
| R6  | Composite FKs           | Applied to the critical tenant relationships: request→unit, work_order→request, assignment→work_order, attachment→request, comment→request, activity_event→request, sla_instance→request. Pattern: `UNIQUE (tenant_id, id)` on parent + `FK (tenant_id, parent_id)`.                                                                                                           | D8                                                                                                                         |
| R7  | Resident ↔ unit         | **`unit_members` table** (a resident may own/occupy several units). Replaces Q77's "simple field".                                                                                                                                                                                                                                                                             | Edge Q35                                                                                                                   |
| R8  | SLA time model          | **Absolute elapsed durations** (24/7), stored/compared in UTC. Org timezone used only for display and calendar-day reports. DST-safe by construction; DST tests still required.                                                                                                                                                                                                | Edge Q32/Q62                                                                                                               |
| R9  | Dashboard               | Basic counts **plus** overdue-SLA counter and per-technician workload.                                                                                                                                                                                                                                                                                                         | D9                                                                                                                         |
| R10 | Accessibility           | Baseline maintained (labels, `:focus-visible`, contrast, icon+text for status). Not a full audit.                                                                                                                                                                                                                                                                              | D10                                                                                                                        |
| R11 | Phase spread            | Floor-plan phases 1–8 remain the skeleton; vendors/preventive/Kanban/landing/PDF/billing spread into P4–P11 after the vertical slice works.                                                                                                                                                                                                                                    | D11                                                                                                                        |
| R12 | Docs language           | `README.md`, ADRs, OpenAPI, code comments: **English**. `docs/ar/*`: Arabic user/ops guides. `Plan.md`/`project.md`: English with Arabic summaries.                                                                                                                                                                                                                            | D12                                                                                                                        |
| R13 | Auth CSRF posture       | Cookie `SameSite=Lax` + **Origin/Referer verification** on every state-changing request + `HttpOnly` + `Secure` in production. Dev and prod both route `/api` through the web origin (Vite proxy in dev, host rewrite/proxy in prod) so the session cookie stays **first-party**.                                                                                              | D2 + edge Q84                                                                                                              |
| R14 | Realtime auth           | Socket.IO authenticates with a **one-time ticket** from `POST /api/v1/realtime/ticket` (first-party call), never with the session cookie cross-origin.                                                                                                                                                                                                                         | D2/N3                                                                                                                      |
| R15 | Worker context          | Every tenant-scoped job payload carries `tenantId` + `requestId`/entity id; the job validates the tenant against the DB **before** any query and runs inside `withTenant()`. Bad payload → dead-letter + Sentry event.                                                                                                                                                         | Edge Q26                                                                                                                   |
| R16 | Dev service substitutes | Storage: `StorageDriver` interface with `local` driver (dev) and `r2` driver (prod). Email: `MailDriver` with `smtp` (Mailpit, dev) and `resend` (prod). Search: `pg_trgm` + `unaccent` (works locally and on Neon).                                                                                                                                                           | practicality                                                                                                               |
| R17 | Repository layout       | App monorepo lives in **`fixflow/`** (sibling to the spec docs and the vendored skill repos). `docs/` inside `fixflow/`.                                                                                                                                                                                                                                                       | practicality                                                                                                               |
| R18 | DB package              | Schema/migrations/client live in **`packages/db`** (not `apps/api/src/db`) because `apps/worker` needs the same schema and the tenant transaction wrapper.                                                                                                                                                                                                                     | deviation from floor plan, justified                                                                                       |
| R19 | Tenant provisioning     | **`POST /api/v1/organizations` is self-serve and lives in P3-T8.** A verified user with no pending/active membership creates the tenant, its six system roles, its directory row, and their own `org_admin` membership in one transaction. P10 owns _editing_ settings/roles/members, not creation.                                                                            | the plan never assigned creation; without it no tenant and no first approver can exist                                     |
| R20 | Public org directory    | Public search reads a dedicated **`organization_directory`** table (`organization_id`, `name`, `slug`) written in the same transaction as the organization. `organizations` keeps its forced `id = current_tenant` policy untouched: cross-tenant search happens against a table with nothing private in it.                                                                   | RLS on `organizations` is what makes it safe, and also what makes search impossible; the public surface becomes the schema |
| R21 | Identity bootstrap read | `organization_members` gains a `FOR SELECT` policy keyed on `app.current_user`, written transaction-locally by the new **`withUser()`**. Reads only, own rows only, permissive alongside isolation.                                                                                                                                                                            | the tenant resolver must read "my memberships" before any tenant context exists                                            |
| R22 | Membership statuses     | `pending` → `active` via approval; **refusal and removal both become `suspended`** (no DELETE, no fourth status). `memberships/me` reports a suspended row so the UI can explain the decision.                                                                                                                                                                                 | status CHECK has three values; deleting the row would erase the "former member" record P6 needs                            |
| R23 | Vendor assignment       | **`work_order_vendor_assignments`**, a table of its own (one live firm per work order), rather than a nullable `member_id` on `work_order_assignments`. A vendor is a party, not a person: the technician assignment carries a cap, a response clock, and a checklist, and making `member_id` nullable would weaken reminders, exports, and recipient selection to express it. | P10-T4 — the plan named the gap ("`work_order_assignments` has no vendor target") without choosing a shape                 |
| R24 | Vendor invoice link     | Edge Q90 ("a vendor invoice requires `work_order_id`") is enforced **where the invoice table is created (P11-T1)**, not by inventing a second invoice table in P10. P10-T4 enforces the same rule on the money document it does own: a quote without a work order is a `400`.                                                                                                  | the plan listed Q90 under P10-T4 while billing is P11; two invoice tables would be duplication                             |
| R25 | Preventive cadence      | `fixed_interval` anchors on the calendar (next slot = previous slot + interval); `from_completion` anchors on reality (`next_run_at` is `null` after generating and resumes from `resolved_at`/`closed_at` + interval). One generation per missed **cycle**, never a replay, and the schedule row is locked with `for update skip locked`.                                     | edge Q86/Q87/Q88; the scan must be safe to run every five minutes                                                          |
| R26 | Preventive requests     | A generated request is filed by the schedule's author with `source = 'staff'`, inherits the category's suggested priority, and gets **no SLA clock**: a preventive job is planned work, not a promise made to a resident. The work order is created unassigned so the dispatcher staffs it like any other job.                                                                 | edge Q89/Q59 keep the clock for reactive work; a clock here would have the engine escalate its own plan                    |

### 0.3 Open parameters adopted from `edgeCases.md` §15

Auto-close after resolution **7 days** (reminder day 3) · technician response timeout **30 min Critical / 4 h High / 24 h otherwise** · stale In-Progress threshold **24 h** · pending-upload TTL **24 h** · R2 object retention after soft delete **30 days** · CSV row limit **100 000** · org delete grace **30 days** · attachment limits **5 MB × 5 images** · presigned URL TTL **5 min** · invitation TTL **7 days** · password-reset TTL **15 min** · reopen window **7 days**.

---

## 1. Global Constraints (apply to every task)

1. **ESM only.** `"type": "module"`; `module`/`moduleResolution` = `NodeNext`; relative imports in backend code use explicit `.js`.
2. **One ORM, one driver:** Drizzle + `pg`. No Prisma, no `postgres`.
3. **One client-state library:** Zustand. Server state is TanStack Query only. No Redux.
4. **Tenant identity never comes from the client.** No `tenantId` in bodies/query params. Zod schemas use `.strict()` and an unknown `tenant_id`/`tenantId` key must produce `400 TENANT_IN_BODY`.
5. **Every tenant query inside `withTenant()`.** Set `app.current_tenant` transaction-locally; never session-scoped.
6. **Runtime DB role must not bypass RLS** (`NOSUPERUSER`, `NOBYPASSRLS`, not the table owner). Verified by an automated test.
7. **No production code without a failing test first.** Red → Green → Refactor. Config files and generated migrations are the only exceptions.
8. **No completion claim without fresh command output.** Run the command, read the result, then report.
9. **Dependencies are added when the feature needs them**, not upfront.
10. **Every finished task updates `project.md`** (status table + log line) and commits.
11. **Arabic is the default locale**; every user-facing string goes through i18next. No hard-coded copy in components.
12. **RTL uses logical properties** (`ms-*`, `me-*`, `ps-*`, `pe-*`, `start-*`, `end-*`). No `left/right` layout utilities except inside explicitly LTR-only artifacts (code blocks, charts axes).
13. **Status/priority is never encoded by color alone** — icon or label always present.
14. **Errors are `{ error: { code, message, details?, requestId } }`** with stable machine-readable codes.
15. **Performance rules from `vercel-agent-skills`:** no barrel-file imports in app code (`bundle-barrel-imports`), no components declared inside components (`rerender-no-inline-components`), derive state during render instead of effects (`rerender-derived-state-no-effect`), no boolean-prop APIs for behavior variants (`composition-patterns`).
16. **Secrets never enter git, logs, or images.** `.env.example` documents names only.

---

## 2. Execution Protocol (how each session runs)

For every task in this plan:

1. **Read** the task, its phase's exit criteria, and the relevant spec section.
2. **TodoWrite** the task steps as separate items; keep exactly one `in_progress`.
3. **Write the failing test** (name it exactly as the task's `Tests:` line says). Run it. Confirm it fails for the right reason.
4. **Implement the minimum** to pass. Run the test. Run the **whole package suite**.
5. **Run the verification command** in the task. Compare output against the expected result.
6. **Refactor** only while green.
7. **Commit** with Conventional Commits (`feat(api): …`, `test(db): …`).
8. **Update `project.md`**: tick the status row, append one log line (`YYYY-MM-DD · P#-T# · what · verify command → result`).
9. **Phase gate:** before starting the next phase, run the phase's _Exit verification_ block and paste real output. A failed or skipped check blocks the phase.

**When the plan is wrong** (a signature doesn't fit, an ordering breaks): write the ruling in `project.md` under _Rulings_, adjust `Plan.md` inline, and continue. Do not silently improvise.

**Review gate:** at the end of each phase, re-read the diff of the phase (`git log --oneline <phase-start>..HEAD` + `git diff`) against the phase's Definition of Done before declaring it complete.

---

## 3. Repository Layout (target)

```text
New folder/
├── Plan.md                     ← this file
├── project.md                  ← living status/log
├── floor plan.md · understand project.en.md · edgeCases.md
├── superpowers/ · floorplan/ · vercel-agent-skills/ · anthropics-skills/   (vendored, not part of the app)
└── fixflow/                    ← app monorepo (git repo)
    ├── apps/
    │   ├── api/                # Express 5 HTTP API
    │   ├── worker/             # BullMQ worker
    │   └── web/                # React + Vite
    ├── packages/
    │   ├── contracts/          # Zod request/response schemas + route registry + OpenAPI doc
    │   ├── db/                 # Drizzle schema, migrations, client, withTenant(), seeds
    │   ├── shared/             # error codes, UUIDv7, permission catalog, date/i18n helpers
    │   └── config/             # tsconfig + eslint presets
    ├── infrastructure/
    │   ├── compose/docker-compose.yml      # postgres, redis, mailpit
    │   └── docker/                          # Dockerfiles (api, worker, web)
    ├── docs/
    │   ├── architecture/  api/  database/  deployment/  decisions/(ADR)  ar/
    │   └── superpowers/plans/               # per-phase detailed plans
    ├── e2e/                    # Playwright
    ├── .github/workflows/
    ├── pnpm-workspace.yaml · package.json · README.md · .env.example
```

---

## 4. Phase Map

| Phase | Theme                                             | Ends with                                                    |
| ----- | ------------------------------------------------- | ------------------------------------------------------------ |
| P0    | Monorepo & tooling                                | installs, typechecks, lints, builds, containers healthy      |
| P1    | Backend foundation                                | API boots with health + docs + DB + logging + error contract |
| P2    | Frontend foundation                               | app shell in AR/EN, RTL/LTR, light/dark, query client        |
| P3    | Auth, membership, RLS spine                       | authenticated, tenant-isolated requests; RLS suite green     |
| P4    | Properties, units, assets                         | property → building → unit → resident linked; asset CRUD     |
| P5    | Maintenance requests slice                        | create request w/ photos → timeline → comments               |
| P6    | Work orders & technician                          | assign → start → resolve → derived request status            |
| P7    | SLA engine                                        | deadlines, pause, escalation, catch-up, breach flag          |
| P8    | Notifications, realtime, worker                   | email in Mailpit, tenant-scoped sockets, jobs idempotent     |
| P9    | Dashboard, reports, search                        | metrics/CSV/PDF + Arabic-aware search                        |
| P10   | Admin: RBAC UI, org settings, vendors, preventive | custom roles, join approvals, vendor quotes, PM schedules    |
| P11   | Billing (EGP, no gateway)                         | invoice from work order, state machine, PDF                  |
| P12   | Test & quality gates                              | 80% domain coverage, E2E suite, CI green                     |
| P13   | DevOps & production demo                          | deployed demo, seed, runbook, ADRs, docs                     |

**Vertical slice completes at the end of P6.** Everything before it is foundation; everything after is depth.

---

# Phase 0 — Monorepo & Tooling

**Objective:** a workspace where `pnpm install`, `pnpm -r typecheck`, `pnpm -r lint`, `pnpm -r build`, `pnpm -r test` all succeed, and Postgres/Redis/Mailpit run in Docker.

**Prerequisite:** none.

### P0-T1 — Initialize the monorepo

- **Files:** `fixflow/package.json`, `pnpm-workspace.yaml`, `.npmrc`, `.gitignore`, `.editorconfig`, `README.md`
- **Deliverable:** root package with `packageManager` pinned, scripts `dev|build|test|lint|typecheck|db:*`, workspace globs `apps/*`, `packages/*`; `git init` inside `fixflow/`.
- **Steps:** `corepack enable` → `corepack prepare pnpm@latest --activate` → create files → `pnpm install`.
- **Verify:** `pnpm -v` prints a version; `pnpm install` exits 0 and creates `pnpm-lock.yaml`.
- **Done when:** install is clean and the lockfile is committed.

### P0-T2 — Shared config packages

- **Files:** `packages/config/package.json`, `packages/config/tsconfig/{base,node,react}.json`, `packages/config/eslint/{base,node,react}.mjs`
- **Deliverable:** `@fixflow/config` exporting tsconfig presets (`base`: strict, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`) and flat ESLint configs (typescript-eslint, import-x, unused-imports, prettier-compat).
- **Tests:** none (config). Verified by use in P0-T3/T4.
- **Verify:** `pnpm -C packages/config lint` exits 0.

### P0-T3 — API and worker skeletons

- **Files:** `apps/api/{package.json,tsconfig.json,src/server.ts,src/app.ts}`, `apps/worker/{package.json,tsconfig.json,src/main.ts}`, `vitest.config.ts` per app
- **Deliverable:** both compile as ESM; `app.ts` exports `createApp(): Express`; `server.ts` starts and logs; worker connects to nothing yet and exits cleanly on SIGTERM.
- **Tests:** `apps/api/src/app.test.ts` — `GET /health/live` → 200 `{status:'ok'}` (placeholder route, replaced in P1-T4).
- **Verify:** `pnpm -C apps/api test` (1 passing) · `pnpm -C apps/api typecheck` · `pnpm -C apps/api build` → `dist/server.js` exists.

### P0-T4 — Contracts and shared packages skeletons

- **Files:** `packages/contracts/{package.json,src/index.ts}`, `packages/shared/{package.json,src/{index.ts,errors.ts,ids.ts}}`
- **Deliverable:** `@fixflow/shared` exports `AppError`, `ErrorCode` union, `uuidv7()` (wraps the `uuidv7` package); `@fixflow/contracts` exports nothing yet but builds.
- **Tests:** `packages/shared/src/ids.test.ts` — `uuidv7()` returns a 36-char string whose first 48 bits are time-ordered (generate two, assert lexicographic order); `errors.test.ts` — `AppError` carries `code`, `status`, `message`.
- **Verify:** `pnpm -C packages/shared test` → 2 passing.

### P0-T5 — Docker Compose infrastructure

- **Files:** `infrastructure/compose/docker-compose.yml`, `.env.example`
- **Deliverable:** `postgres:17` (port 5432, volume, `POSTGRES_DB=fixflow`), `redis:7` (6379), `mailpit` (1025 SMTP / 8025 UI), healthchecks, named volumes.
- **Verify:** `docker compose -f infrastructure/compose/docker-compose.yml up -d` → `docker compose ps` shows 3 healthy; `docker exec` a `psql -c 'select 1'` succeeds; Mailpit UI reachable at `http://127.0.0.1:8025`.
- **Done when:** all three report healthy and `.env.example` documents every variable the apps will read (DB, Redis, SMTP, session secret, R2, Resend, Sentry, app URLs).

### P0-T6 — Git hooks and CI baseline

- **Files:** `.husky/{pre-commit,commit-msg}`, `lint-staged.config.mjs`, `commitlint.config.js`, `.github/workflows/ci.yml`
- **Deliverable:** pre-commit runs lint-staged (eslint --fix + prettier); commit-msg enforces Conventional Commits; CI runs install (frozen lockfile) → lint → typecheck → test → build on push/PR with pnpm cache.
- **Verify:** a deliberately malformed commit message is rejected locally; `git commit -m "chore: init"` succeeds; CI workflow file parses (`pnpm dlx yaml-lint` or `gh workflow view` if pushed).
- **Done when:** hooks fire and CI YAML is valid.

### Phase 0 — Exit verification

```bash
pnpm install --frozen-lockfile
pnpm -r typecheck
pnpm -r lint
pnpm -r test
pnpm -r build
docker compose -f infrastructure/compose/docker-compose.yml ps
```

**Definition of Done:** five commands exit 0; three containers healthy; `project.md` initialized with the structure and status table; first commit(s) present.

---

# Phase 1 — Backend Foundation

**Objective:** an API that boots with validated config, structured logs, a stable error contract, a real DB connection, a migration workflow, RLS-capable roles, health endpoints, and Swagger docs.

### P1-T1 — Config validation

- **Files:** `apps/api/src/config/env.ts`, `apps/api/src/config/env.test.ts`
- **Deliverable:** Zod schema parsing `process.env`; typed `env` export; fail-fast with a readable multi-issue message; `.env` loaded only outside production.
- **Tests:** missing `DATABASE_URL` → throws with `DATABASE_URL` in the message; `PORT` defaults to 4000; `NODE_ENV=production` without `SESSION_SECRET` → throws; unknown extra keys are stripped (not fatal).
- **Verify:** `pnpm -C apps/api test config/env` → 4 passing.

### P1-T2 — Logger and request context

- **Files:** `apps/api/src/lib/logger.ts`, `apps/api/src/middleware/request-context.ts`
- **Deliverable:** Pino logger with redaction paths (`req.headers.cookie`, `req.headers.authorization`, `password`, `token`, `secret`), `pino-http` with a `requestId` (from `x-request-id` or generated), child logger on `req.log`.
- **Tests:** a request without `x-request-id` gets one in the response header and in a log line; a request with a supplied id echoes the same id; cookie/authorization values never appear in captured log output.
- **Verify:** `pnpm -C apps/api test middleware/request-context` → 3 passing.

### P1-T3 — Error contract

- **Files:** `packages/shared/src/errors.ts`, `apps/api/src/middleware/error-handler.ts`, `apps/api/src/middleware/not-found.ts`
- **Deliverable:** `AppError(code, status, message, details?)`; handler mapping `ZodError` → `400 VALIDATION_ERROR` with field details, `AppError` → its status, unknown → `500 INTERNAL_ERROR` (message hidden in production); every response body `{ error: { code, message, details?, requestId } }`.
- **Tests:** unknown route → `404 NOT_FOUND`; thrown `AppError('FORBIDDEN',403)` → 403 with code; invalid Zod body → 400 with `details` array; unknown throw in production → no stack/message leak.
- **Verify:** `pnpm -C apps/api test middleware/error` → 4 passing.

### P1-T4 — App wiring, security middleware, health

- **Files:** `apps/api/src/app.ts`, `src/middleware/security.ts`, `src/routes/health.ts`
- **Deliverable:** helmet, cors (origin allowlist from env, `credentials: true`), compression, cookie-parser, `express.json({limit:'1mb'})`, global rate limiter (Redis store when `REDIS_URL` set, memory otherwise); `GET /health/live` (200 always), `GET /health/ready` (checks DB + Redis, 503 with per-check detail when down); graceful shutdown on SIGTERM.
- **Tests:** `/health/live` 200 without DB; `/health/ready` 503 when DB ping fails (mock), 200 when both pass; CORS preflight from a disallowed origin has no `access-control-allow-origin`; a 429 body follows the error contract.
- **Verify:** `pnpm -C apps/api test` (all) · `pnpm -C apps/api dev` then `curl -i localhost:4000/health/ready` → 200 JSON with `checks.db: 'ok'`.

### P1-T5 — Database client, roles, and migration workflow

- **Files:** `packages/db/{package.json,drizzle.config.ts,src/{client.ts,index.ts}}`, `packages/db/sql/000_roles.sql`, `packages/db/migrations/*`, root script `db:roles`
- **Deliverable:** `pg.Pool` from env; Drizzle instance; `db:generate` / `db:migrate` / `db:studio` scripts; bootstrap SQL creating `fixflow_owner` (owner), `fixflow_app` (`NOSUPERUSER NOBYPASSRLS`, granted DML), `fixflow_readonly`; a first migration creating `_health_check` or the `users` table to prove the pipeline.
- **Tests:** integration (Testcontainers): migrate applies cleanly on an empty DB and is idempotent on re-run; `select rolbypassrls from pg_roles where rolname='fixflow_app'` → `false`; app role can `INSERT`/`SELECT` but not `CREATE TABLE`.
- **Verify:** `pnpm db:migrate` against the compose DB → exit 0; `psql -c` role assertions match.
- **Done when:** migrations run from a clean database and the role guarantees are proven by test.

### P1-T6 — OpenAPI baseline and Swagger UI

- **Files:** `packages/contracts/src/openapi.ts`, `apps/api/src/routes/docs.ts`
- **Deliverable:** `OpenAPIRegistry` + `OpenApiGeneratorV31`; `/api/v1/openapi.json` and `/api/v1/docs` (Swagger UI); health routes registered as the first documented paths; a typed client-generation script (`openapi-typescript` → `packages/contracts/src/generated/api.d.ts`, gitignored in dev, generated in CI).
- **Tests:** `GET /api/v1/openapi.json` → 200, `openapi` starts with `3.1`, `paths` contains `/health/live`; `/api/v1/docs` → 200 HTML.
- **Verify:** `pnpm -C apps/api test routes/docs` · open docs URL and confirm the health path renders.

### P1-T7 — Test harness

- **Files:** `apps/api/test/helpers/{db.ts,app.ts,factory.ts}`, `vitest.config.ts` (projects: unit, integration)
- **Deliverable:** Testcontainers Postgres helper that migrates once per run and truncates between tests; `supertest` app factory; Faker-based factories scaffolding; `withTenant` placeholder to be filled in P3.
- **Tests:** the harness itself — a test inserts a row and a following test sees an empty table (isolation works).
- **Verify:** `pnpm -C apps/api test:integration` → green with a container started and stopped.

### Phase 1 — Exit verification

```bash
pnpm -C apps/api test && pnpm -C apps/api typecheck
pnpm db:migrate
curl -s localhost:4000/health/ready | jq '.status, .checks'
curl -s localhost:4000/api/v1/openapi.json | jq '.openapi, (.paths|keys)'
```

**Definition of Done:** API serves health, docs, and the error contract; migrations and roles proven by tests; logs carry request ids and leak no secrets.

---

# Phase 2 — Frontend Foundation

**Objective:** a responsive app shell that works in Arabic (default) and English, RTL and LTR, light and dark, wired to the API through a typed client — before any business screen exists.

### P2-T1 — Vite app, TypeScript, proxy

- **Files:** `apps/web/{package.json,index.html,vite.config.ts,tsconfig.json,src/main.tsx,src/App.tsx}`
- **Deliverable:** React 19 + Vite; **dev proxy `/api` → `http://127.0.0.1:4000`** (keeps the cookie first-party, R13); `@` path alias; env typing for `VITE_*`.
- **Verify:** `pnpm -C apps/web dev` serves; `/api/health/live` through the dev server returns 200.

### P2-T2 — Tailwind, design tokens, theme

- **Files:** `src/styles/globals.css`, `components.json` (shadcn), `src/components/theme/{theme-provider.tsx,theme-toggle.tsx}`
- **Deliverable:** design tokens as CSS variables for **light and dark** using the floor-plan palette (primary `#2563EB`, indigo `#4F46E5`, teal `#0D9488`, success/warning/danger/info), radius/space/type scale; fonts Inter + IBM Plex Sans Arabic via `@font-face`/CDN with `font-display: swap`; theme provider persisting `light|dark|system` in `localStorage` and applying the class before first paint (inline script, no flash).
- **Tests:** theme toggle persists across reload; first visit with no stored value follows the system preference; `document.documentElement.classList` matches.
- **Verify:** `pnpm -C apps/web test` → theme tests green; visual check in both themes.
- **Note:** if shadcn's Tailwind v4 tooling fails, fall back to Tailwind 3.4 and record the ruling in `project.md`.

### P2-T3 — shadcn/ui base components

- **Files:** `src/components/ui/*` (button, input, label, card, badge, dialog, dropdown-menu, select, table, tabs, toast/sonner, skeleton, tooltip, sheet, avatar, separator, form)
- **Deliverable:** only the components P2–P6 need, installed via the CLI so they remain editable source.
- **Verify:** a `src/components/ui/smoke.test.tsx` renders Button, Badge, Dialog, Table without warnings.

### P2-T4 — i18n, direction, and formatting

- **Files:** `src/i18n/{index.ts,config.ts}`, `public/locales/{ar,en}/{common,auth,requests,workorders,settings,errors}.json`, `src/lib/{direction.ts,format.ts}`
- **Deliverable:** i18next with `ar` default + `en`; `dir` set on `<html>` from the active language; language persisted; `formatDate/formatNumber/formatCurrency` helpers using `Intl` with `ar-EG` for prose and Western digits for tables (edge Q83); `<bdi>`/`dir="auto"` usage documented for mixed text.
- **Tests:** switching language flips `document.documentElement.dir` and keeps the route and form values (edge Q85); `formatNumber` yields Latin digits in table context; missing key falls back to English then to the key.
- **Verify:** `pnpm -C apps/web test` i18n suite green; manual switch on a half-filled form.

### P2-T5 — App shell, routing, guards

- **Files:** `src/app/{router.tsx,providers.tsx}`, `src/components/layout/{app-shell.tsx,sidebar.tsx,topbar.tsx,nav-items.ts}`, route modules
- **Deliverable:** collapsible sidebar (start side, flips in RTL via logical properties), topbar with search placeholder, notifications slot, user menu, theme toggle, language switcher; routes for `dashboard`, `requests`, `work-orders`, `properties`, `assets`, `settings`, `auth/*`, `landing`; lazy routes per feature; 404 and error boundaries.
- **Tests:** sidebar renders on the inline-start side in both directions (assert computed style/logical class); unknown route renders 404; a protected route redirects to login when unauthenticated (placeholder guard until P3).
- **Verify:** `pnpm -C apps/web test` · manual: resize to 375px — sidebar collapses to a sheet.

### P2-T6 — API client, query layer, form primitives

- **Files:** `src/lib/{api.ts,api-error.ts,query-client.ts}`, `src/components/form/{form-field.tsx,form-error.tsx}`, `src/hooks/use-toast.ts`
- **Deliverable:** fetch wrapper with `credentials:'include'`, `x-request-id` passthrough, `ApiError` normalization to `{code,message,details}`, 401 → session-expired handler hook; TanStack Query client with sane defaults (no retry on 4xx, retry once on network); RHF + Zod resolver field wrapper rendering translated errors; a `useAppMutation` that toasts success/error.
- **Tests:** `api.ts` maps a `{error:{code}}` body to `ApiError` with the code; a 401 triggers the registered handler exactly once; a form with a failing Zod rule shows the translated message and does not submit.
- **Verify:** `pnpm -C apps/web test` → all green.

### P2-T7 — Landing page

- **Files:** `src/features/landing/*`, route `/`
- **Deliverable:** a deliberately designed, restrained landing page: product line “Maintenance Operations, Under Control.”, three-value proposition, workflow strip (request → assign → resolve), language/theme aware, CTA to login/register. Apply `anthropics-skills/skills/frontend-design` (distinctive, not the SaaS-card default) and the `web-design-guidelines` checklist (focus rings, image dimensions, `prefers-reduced-motion`).
- **Tests:** renders in AR and EN; both CTAs route correctly; no horizontal scroll at 375/768/1440.
- **Verify:** `pnpm -C apps/web test` + screenshot review in 4 combinations (AR/EN × light/dark).

### Phase 2 — Exit verification

```bash
pnpm -C apps/web test && pnpm -C apps/web typecheck && pnpm -C apps/web build
pnpm -C apps/web dev   # then check: /, /ar + dark, /en + light, 375px
```

### Phase 2 — As built (deviations from the text above)

Recorded so the plan and the code stay reconcilable; reasons in `project.md` §6.

| Item              | Planned                                                           | Built                                                                                                                       | Why                                                                                                                                                                                                                          |
| ----------------- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| shadcn components | CLI-installed set (dialog, select, table, tabs, avatar, sheet, …) | Hand-written `Button`, `Badge`, `Card`, `Label`, `Input`, `Field`, `Skeleton` using the same CVA pattern                    | Only these are referenced before P4; the CLI would have added unused Radix packages and a `components.json` to maintain. The rest arrive with the screens that need them.                                                    |
| `components.json` | shadcn CLI config                                                 | not added                                                                                                                   | Nothing consumes it yet; adding it would imply a generated-source workflow that is not in use.                                                                                                                               |
| Form primitives   | `components/form/{form-field,form-error}.tsx` + `use-toast`       | `Field` render-prop in `primitives.tsx` + `sonner` `Toaster` in `providers.tsx`                                             | The render prop owns `htmlFor` and `aria-describedby` (hint **and** error) in one place; a wrapper component could not reach the input's id without context. `use-toast` is unnecessary because `sonner` is called directly. |
| i18n files        | `public/locales/*` fetched                                        | `src/i18n/locales/{ar,en}.json` bundled                                                                                     | Two locales; fetching would add a round trip and a loading state to every first paint.                                                                                                                                       |
| i18n tests        | not specified                                                     | 39 tests: setup, switch, persistence, parity, no-empty, no-English-in-Arabic, screen-copy completeness, `index.html` parity | The parity and completeness tests are what keep a bilingual product from silently degrading.                                                                                                                                 |
| `src/App.tsx`     | listed                                                            | absent                                                                                                                      | The router mounts directly from `main.tsx`; an `App` component would only forward props.                                                                                                                                     |
| Sidebar guard     | "protected route redirects to login"                              | routes are public until P3, and the login page says so                                                                      | A guard with no session model would be a stub; P3-T9 delivers the real one.                                                                                                                                                  |
| Theme placement   | `components/theme/*`                                              | `lib/theme.ts` + `stores/theme-store.ts` + `components/layout/theme-toggle.tsx`                                             | Theme is state plus a DOM side effect, not a component concern; keeping it in `lib`/`stores` lets tests import it without React.                                                                                             |

**Definition of Done:** shell usable in both languages/directions/themes; API client and query layer proven; landing page complete; every string translated.

---

# Phase 3 — Auth, Membership, and the RLS Spine

**Objective:** the security core. Sessions in Redis, memberships, roles/permissions with deny-wins, tenant resolution, forced RLS, composite FKs, and a test suite that proves tenant isolation.

### P3-T1 — Identity schema

- **Status:** ✅ done 2026-11-27
- **Files:** `packages/db/src/schema/{users.ts,organizations.ts,memberships.ts,index.ts}`, migration `0001_first_silver_samurai.sql`
- **Deliverable:** `users` (global: email unique lower-cased, password_hash, name, locale, email_verified_at, status, invalid_email flag, deleted_at); `organizations` (name, slug unique, timezone default `Africa/Cairo`, settings jsonb, deleted_at, deleted_grace_until); `organization_members` (tenant_id, user_id, status `pending|active|suspended`, joined_at, unique(tenant_id,user_id), unique(user_id) for the MVP single-membership constraint enforced at service layer only — **no** DB unique here).
- **Tests:** email uniqueness is case-insensitive; a user can be inserted with two memberships (schema allows it, proving R1 is app-level); slug format validation rejects spaces/uppercase.
- **Verify:** `pnpm -C packages/db test` → 3 passing.
- **As built:** 22 tests (`src/schema/schema.integration.test.ts`), and the suite also pins the defaults (`Africa/Cairo`, `settings = {}`), the `(tenant_id, id)` composite unique the FKs depend on, and that `users` carries no tenant column. Slug format is a CHECK constraint (`^[a-z0-9]+(-[a-z0-9]+)*$`, 2–48 chars), so an uppercase or spaced slug is rejected by the database, not only by a validator. `unique(user_id)` intentionally absent, with the reason in the schema comment.

### P3-T2 — RBAC schema with deny

- **Status:** ✅ done 2026-11-27
- **Files:** `packages/db/src/schema/{roles.ts,permissions.ts}`, `packages/shared/src/permissions.ts`, seed migration for the permission catalog + system roles
- **Deliverable:** `roles` (tenant_id, name, is_system, is_disabled), `permissions` (global catalog: `request.create`, `request.create_on_behalf`, `request.assign`, `request.close`, `request.cancel`, `request.view_all`, `request.view_own`, `workorder.update_status`, `workorder.log`, `member.manage`, `role.manage`, `property.manage`, `asset.manage`, `sla.manage`, `vendor.manage`, `quote.approve`, `report.view`, `invoice.manage`), `role_permissions` (effect `allow|deny`), `member_roles`. System roles seeded: Org Admin, Manager, Technician, Employee, Resident, Vendor — each read-only (`is_system`).
- **Deliverable (pure logic):** `evaluatePermissions(assignments) → Set<permission>` where any `deny` wins over any `allow` (edge Q19).
- **Tests:** allow+deny on the same permission → denied; two roles where one allows and other is silent → allowed; disabled role grants nothing; system role cannot be edited (service guard) — the last two land in P3-T8/P10.
- **Verify:** `pnpm -C packages/shared test permissions` → 4 passing.
- **As built:** catalog seeded by migration `0002_minor_scream.sql` (18 rows, `ON CONFLICT DO NOTHING`); `evaluatePermissions` takes `RoleGrants[]` including a `disabled` flag, so "disabled role grants nothing — not even its denials" is testable now rather than in T8. 6 shared tests (4 evaluator + 2 role-table) and 14 DB tests (`src/schema/roles.integration.test.ts`): unknown permission → `23503`, `effect` check → `23514`, duplicate role name inside one tenant → `23505` but allowed across tenants, `is_system` without a `system_key` → `23514`, and cross-tenant grant/assignment rows rejected by the composite FKs. System roles are **not** seeded by migration — a migration cannot know a tenant id — so they are defined in `SYSTEM_ROLES` and created at registration (P4); `org_admin` alone ships with all 18 grants.

### P3-T3 — RLS policies and `withTenant()`

- **Status:** ✅ done 2026-11-27
- **Files:** `packages/db/sql/rls.sql` (or migration), `packages/db/src/tenant.ts`, `packages/db/src/tenant.test.ts`
- **Deliverable:** for every tenant table: `ENABLE`+`FORCE ROW LEVEL SECURITY`, `tenant_isolation` policy `USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)` with matching `WITH CHECK`, granted to `fixflow_app`; `UNIQUE (tenant_id, id)` on each parent; helper `withTenant<T>(tenantId, fn)` that opens a transaction, runs `select set_config('app.current_tenant', $1, true)`, passes the tx-scoped Drizzle handle, and commits/rolls back.
- **Tests (the flagship suite, `tenant.test.ts`):**
  1. Tenant A reads only its own rows.
  2. Tenant A cannot select Tenant B rows (empty result, no error).
  3. Tenant A cannot update or delete Tenant B rows (0 rows affected).
  4. Inserting a row with Tenant B's `tenant_id` from A's context fails (`WITH CHECK`).
  5. No tenant context → zero rows and rejected writes.
  6. Invalid tenant string → fails safely, not silently zero.
  7. **Pool reuse:** two sequential `withTenant` calls on the same pool with different tenants do not leak context (assert with a single-connection pool).
  8. `fixflow_app` has `rolbypassrls = false`.
  9. Cross-tenant composite FK is rejected (`request` in A referencing `unit` in B).
- **Verify:** `pnpm -C packages/db test tenant` → 9 passing against Testcontainers.
- **As built:** policies live in migration `0003_tenant_isolation.sql` (a `--custom` migration, since drizzle cannot express RLS) on all five tenant tables; `organizations` uses `id = …` rather than `tenant_id`, because it _is_ the tenant. All nine cases pass, split across two files: `tenant.integration.test.ts` (the mechanism, on a probe table, from P1-T5) and `tenant-rls.integration.test.ts` (the product tables, 11 tests). Case 9 uses `member_roles` (member from A + role from B) since `request`/`unit` do not exist yet. Case 6 (invalid tenant string) is handled in `withTenant` by validating the id before opening a transaction: a bad id throws rather than casting to zero rows. One extra test enumerates `pg_class` and fails if any future table with a `tenant_id` column lacks `ENABLE`+`FORCE`+a policy, and another asserts `fixflow_app` cannot create tables at all.

### P3-T4 — Session store

- **Status:** ✅ done 2026-11-27
- **Files:** `apps/api/src/modules/auth/session-store.ts`, `session-store.test.ts`
- **Deliverable:** create (32-byte random id, key `sess:<id>`, TTL 7d, sliding refresh on activity), read, destroy, `destroyAllForUser(userId, exceptSessionId?)` using a `user_sessions:<userId>` set index; payload `{userId, activeTenantId, createdAt, lastSeenAt, ip?, userAgent?}`. Redis failure surfaces as `503 SESSION_STORE_UNAVAILABLE`, never a silent anonymous request.
- **Tests:** create→read roundtrip; expired session reads null; `destroyAllForUser` keeps the excepted session and deletes the rest; a Redis-down fake client produces the 503 code.
- **Verify:** `pnpm -C apps/api test session-store` → 4 passing.
- **As built:** 8 tests. `read()` is a pure read and `touch()` does the sliding refresh, so the middleware can throttle writes to `SESSION_TOUCH_INTERVAL_MS` (60 s) instead of putting a Redis write on every request; two extra tests cover a corrupt payload (deleted, reported absent, never a permanent 500) and logging out twice. The client is `ioredis`, hidden behind a seven-method interface. Also verified against the real compose Redis: `sess:<id>` carries a ~7-day TTL, `user_sessions:<userId>` holds the index, and `destroyAllForUser` kept exactly the excepted session.

### P3-T5 — Password hashing, registration, verification

- **Status:** ✅ done 2026-11-27
- **Files:** `apps/api/src/modules/auth/{password.ts,service.ts,controller.ts,routes.ts}`, contracts schemas
- **Deliverable:** Argon2id hash/verify; `POST /api/v1/auth/register` (email, password ≥10 chars with a strength check, name, locale) → creates user + verification token (hashed, 24 h) + queues email; `POST /auth/verify-email`; `POST /auth/resend-verification` (throttled); login blocked until verified with `EMAIL_NOT_VERIFIED` (edge Q3) and triggering a throttled resend.
- **Tests:** register → verify → login works; duplicate email → `409 EMAIL_TAKEN`; login before verification → 403 `EMAIL_NOT_VERIFIED` + exactly one resend queued within the throttle window; token reuse → `410 TOKEN_USED`; token expired → `410 TOKEN_EXPIRED`.
- **Verify:** `pnpm -C apps/api test auth/register` → 5 passing.
- **As built:** 12 service tests + 10 HTTP tests + 4 OpenAPI tests. No `controller.ts`: the router parses with the contract schema (`lib/validate.ts`) and calls the service, so a separate layer would only forward arguments. The "login before verification" case moved to **T6**, because login does not exist until then. Argon2id is pinned to explicit parameters (19 MiB, t=2, p=1) rather than library defaults so a dependency bump cannot silently weaken new hashes. Password strength rejects denylisted values, single-repeated-character strings, sequential runs, and the address's own local part. Emails are queued through an `EmailQueue` port — `SmtpEmailQueue` sends real mail today (rendered AR+EN in `lib/email-templates.ts`), `InMemoryEmailQueue` records in tests, and P8 swaps in BullMQ without touching the service. Tokens are stored as SHA-256 only, with a partial unique index that allows exactly one live token per purpose. `WEB_PUBLIC_URL`/`SMTP_*` come from the existing env schema.

### P3-T6 — Login, logout, session cookie, CSRF

- **Status:** ✅ done 2026-11-27
- **Files:** `apps/api/src/modules/auth/{service.ts,routes.ts,session-cookie.ts,session-cookie.test.ts}`, `apps/api/src/lib/{rate-limiter.ts,rate-limiter.test.ts,redis.ts}`, `apps/api/src/middleware/{csrf.ts,csrf.test.ts}`, `packages/shared/src/errors.ts` (`headers`), `packages/contracts/src/auth.ts` (`loginRequestSchema`, `loginResponseSchema`, `meResponseSchema`)
- **Deliverable:** `POST /auth/login` (email+password, rate-limited by IP+email composite key, **no** account lock — edge Q2) sets `ff_session` `HttpOnly; Path=/; SameSite=Lax; Secure in prod`; `POST /auth/logout`; `GET /auth/me`; `authenticate` middleware attaching `req.auth = {userId, sessionId, activeTenantId}`; `csrf` middleware verifying `Origin`/`Referer` against the allowlist on non-GET (R13) and rejecting unknown keys containing `tenant` with `400 TENANT_IN_BODY`.
- **Tests:** login sets a cookie with the right flags; wrong password → `401 INVALID_CREDENTIALS` (same shape as unknown email — no enumeration); logout destroys the session and a reused cookie is 401; POST without `Origin` → 403 `CSRF_ORIGIN_REJECTED`; POST body with `tenant_id` → 400 `TENANT_IN_BODY`; 11 rapid failures → 429 with the error contract.
- **Verify:** `pnpm -C apps/api test auth/login` → 6 passing.
- **As built:** **83 tests** in the auth module + limiter + guard (9 rate-limiter · 11 session-cookie · 11 csrf · 21 service integration · 20 HTTP integration · plus the existing store/password suites), api suite 158, repo 327.
  - **Login order is the design.** Rate-limit **before** looking at the password (otherwise unlimited guesses as long as they fail), then verify against a lazily-computed dummy Argon2 hash when no user matches (so "unknown address" and "wrong password" cost the same time), then `EMAIL_NOT_VERIFIED` with a re-issued link. Wrong password and unknown address return the identical code, status, and message.
  - **`resendVerification` deliberately bypassed.** It is throttled to stop anonymous mail-bombing; a login-triggered resend calls `issueVerification` directly and relies on the login limiter instead (≤10 per 15 min per account). Only the token hash is stored, so the link is re-minted rather than re-sent. A mailer failure is logged via `onBackgroundError` and still answers 403.
  - **`ff_session` = `<id>.<HMAC-SHA256(id)>`**, compared with `timingSafeEqual`. Rotation of `SESSION_SECRET` invalidates every cookie. Node's `cookie-parser` (already in `applySecurityMiddleware`) exposes it; no new middleware.
  - **`GET /auth/me` slides the session** on a 60 s throttle (`SESSION_TOUCH_INTERVAL_MS`) and re-issues the cookie only when the server actually extended the TTL — otherwise the browser would expire a session the store had already dropped.
  - **`AppError` gained an optional `headers` map** so a 429 can carry `Retry-After` computed from Redis's real `PTTL` (rounded up, min 1). `errorHandler` applies it before the body.
  - **CSRF:** strict `Origin` allow-list, `Referer` as fallback, `Origin: null` and unparseable referers rejected, safe methods untouched. **Deviation, flagged for the user:** a request with no `Origin` _and_ no `Referer` is **allowed** (curl, workers, tests, mobile); the plan said 403. Rationale in `project.md` §6 — switching to "required" is a one-line change if the user prefers the plan's rule.
  - **Not built here, and not stubbed:** `authenticate` (attaches `req.auth`) and `TENANT_IN_BODY`. Both need a resolved tenant, which does not exist until P3-T9/T10; `GET /auth/me` resolves identity through `AuthService.getMe` instead, and `SessionCookie.read` is the piece the middleware will reuse. Adding them now would be dead code carrying a permanently-`null` tenant, which the P2 review explicitly removed. **Closed:** `authenticate` was folded into `requireTenant` in P3-T9, and `TENANT_IN_BODY` shipped in the 2026-11-28 audit as `middleware/tenant-in-body.ts` mounted on the versioned router (it never needed a tenant — only the refusal).
  - **`logout-all` and the security `ALTER`s** stay where the plan puts them: **P8-T2** and **P8-T4**.
  - `lib/redis.ts` opens the single ioredis connection used by both the store and the limiter, with `maxRetriesPerRequest: 1` so an outage answers 503 in about one retry instead of hanging for the default twenty; `/health/ready` now probes Redis as well as PostgreSQL.

### P3-T7 — Password reset and email change

- **Status:** ✅ done 2026-11-27
- **Files:** `apps/api/src/modules/auth/{service.ts,routes.ts}`, `apps/api/src/lib/{email-queue.ts,email-templates.ts}`, `packages/contracts/src/auth.ts`, `apps/api/src/openapi/paths/auth.ts`, `apps/api/src/server.ts`
- **Deliverable:** `POST /auth/forgot-password` (always the same **202** response, rate-limited 5 per 15 min per IP+address, 60 s mail throttle — edge Q5), `POST /auth/reset-password` (15 min, single use, revokes **all** sessions on success and clears the cookie — edge Q1), `POST /auth/change-email` + `POST /auth/change-email/confirm` → two confirmations (old + new, edge Q7) applying only after both.
- **Tests:** unknown email → 202 identical body; reset link used twice → 410; after reset the old session cookie is 401; email change pending does not alter login email until the second confirmation; confirmation of only one side leaves the email unchanged.
- **Verify:** `pnpm -C apps/api test auth/reset` → 8 passing; `pnpm -C apps/api test auth/email-change` → 9 passing.
- **As built:** 8 reset tests + 9 email-change tests + 6 new route tests + 4 template tests, api suite **185**, repo **354**.
  - **`forgot-password` is uniformly opaque.** Unknown address, deactivated account, `email_invalid` flag, ask-within-throttle and mail-sent all return `202 {"accepted":true}`. The limiter runs **before** the lookup (counting after would make probing free), keyed on client address _and_ address so a shared office cannot be locked out by a colleague.
  - **Reset hashes outside the transaction.** Argon2id costs tens of milliseconds by design; holding a pooled connection for that long would queue every other reset behind it. Correctness does not depend on it: the token is claimed with a conditional `used_at is null` update inside the transaction, so of two concurrent submissions exactly one succeeds and the other gets `410 TOKEN_USED`.
  - **A reset ends every session and verifies the address.** See `project.md` §6 for why: following the link proves inbox control, and _every_ session must die because the caller is a link rather than a login.
  - **Email change is one row.** `token_hash` = the new address's token; `payload` = `{newEmail, oldTokenHash, oldConfirmedAt, newConfirmedAt}`. This works within the existing one-live-token-per-purpose index and the three-value `purpose` CHECK, so no migration was needed. The side a token belongs to is derived from the row, never from the request.
  - **Two templates, one detail line.** `email-change` became `email-change-old` / `email-change-new`, and `renderEmail` renders an optional `detail` paragraph — that is how the current address is told _which_ address is being added.
  - **Email change is re-checked at the end.** Availability is verified at request time and again on the final confirmation (a day passes in between); a unique violation rolls the transaction back into `409 EMAIL_TAKEN` and the account keeps its address.
  - **`resetLimiter`** is wired in `server.ts` at 5 per 15 minutes. OpenAPI documents all four paths and the six new component schemas.
  - **Not built here, deliberately:** `logout-all` and the security `ALTER`s stay in P8-T2/P8-T4; the auth UI for these flows is P3-T10.

### P3-T8 — Membership, join requests, tenant resolution

- **Status:** ✅ done 2026-11-27
- **Files:** `packages/db/src/schema/organization-directory.ts`, migrations `0005_tiny_molly_hayes.sql` + `0006_self_membership_read.sql`, `packages/db/src/tenant.ts` (`withUser`), `packages/contracts/src/{organizations,memberships}.ts`, `apps/api/src/modules/organizations/{service,routes}.ts`, `apps/api/src/modules/memberships/{service,routes}.ts`, `apps/api/src/lib/{require-session,pg-errors}.ts`, `apps/api/src/modules/auth/{service,routes,session-store}.ts`, `apps/api/src/openapi/paths/organizations.ts`, `apps/api/src/routes/api.ts`, `apps/api/src/server.ts`
- **Deliverable:** `GET /organizations/search?q=` (public, minimal fields — id, name, slug: no member counts, and no `city` column exists yet); `POST /organizations` (self-serve tenant creation, R19); `POST /memberships/join` (creates pending + emails every active holder of `member.manage`); `POST /organizations/:organizationId/members/:membershipId/approve|reject` and `DELETE …/:membershipId` (behind `member.manage`); `GET /memberships/me`; `POST /auth/session/tenant` rejecting a switch with `409 SINGLE_MEMBERSHIP` (R1), last-admin guard on removal (edge Q14), removal suspends the row and destroys the member's sessions (edge Q15).
- **Tests:** a pending member cannot act (`403 MEMBERSHIP_PENDING`); approval flips the status and grants the `resident` role; a second membership attempt → 409; removing the last admin → `409 LAST_ADMIN`; a removed member's session is invalid immediately; a manager of tenant A reaching into tenant B → 404; public search needs no session; `login` reports the resolved tenant.
- **Verify:** `pnpm -C apps/api test members` → 13 passing · `test memberships/routes` → 9 · `pnpm -C packages/db test self-read` → 6.
- **As built:** 13 service + 9 HTTP + 6 database tests, api suite **210**, repo **385**.
  - **`organization_directory`** is the public projection (R20). It is written in the same transaction as the organization, has no RLS, and holds nothing but `organization_id`, `name`, and `slug` — so "public fields" is a schema fact, not a promise made by a `WHERE` clause.
  - **`withUser()` + a `FOR SELECT` policy** (R21) solve the resolver's chicken-and-egg problem: reads of your own membership rows with no tenant context, nothing else, and no writes. A DB test also proves the tenant's own roster view is unchanged.
  - **Approval assigns `resident` by default** — the narrowest shipped role, holding no permissions. Belonging and capability stay separate decisions.
  - **Refusal and removal are both `suspended`** (R22), differing only in the email sent and whether sessions are killed; a re-request flips the same row back to `pending` with `onConflictDoUpdate`, so the `(tenant, user)` unique constraint is never the thing that decides policy.
  - **Member actions are nested under the organization** so the target can be looked up without a cross-tenant read, while authority still comes from the caller's own membership row there (an HTTP test proves a foreign membership id gives 404).
  - **Login resolves the tenant server-side**; `SessionStore.setActiveTenant()` re-points a live session without a new id, which is what lets a session opened while pending pick the tenant up after approval.
  - **Known limitation, deliberate:** a database-level guarantee that a non-member cannot insert an `active` row would need a `BEFORE INSERT` trigger (a same-table `WITH CHECK` recurses). The service is the only writer today; scheduled for P12 hardening and recorded in `project.md` §6.

### P3-T9 — Permission and tenant guards

- **Status:** ✅ done 2026-11-27
- **Files:** `apps/api/src/middleware/{auth-context,require-tenant,require-permission}.ts` (+ `require-permission.test.ts`, `require-permission.integration.test.ts`), `apps/api/src/modules/memberships/{service,routes}.ts`, `packages/contracts/src/memberships.ts`, `apps/api/src/openapi/paths/organizations.ts`
- **Deliverable:** `requireTenant` resolving the tenant from the path or the session and loading the membership row + effective permissions in one session read; `requirePermission(code)` refusing with `403 FORBIDDEN` over a set recomputed per request (no cache — edge Q20); resource-level rule `404` for anything outside the caller's tenant (edge Q23). First consumer: `GET /organizations/:organizationId/members`.
- **Tests:** an org_admin reads the roster; a member whose roles grant nothing gets `403`; a pending applicant gets `403 MEMBERSHIP_PENDING`; a stranger's tenant is `404`; revoking `member.manage` refuses the next request on the same session; no session is `401`. Plus five unit tests of the guard itself.
- **Verify:** `pnpm -C apps/api test require-permission` → 11 passing (5 unit + 6 HTTP).
- **As built:** 5 unit + 6 HTTP tests, api suite **221**, repo **396**.
  - **One session read, not two.** `authenticate` was folded into `requireTenant` (ruling in `project.md` §6): the identity-only routes already read the session inside their service, so a separate middleware would have had a single caller and cost a second Redis round-trip.
  - **`getAuth`/`getTenantAuth` throw a 500** when a handler is wired without the guard, rather than defaulting to anonymous — an authorisation mistake must not become a quiet data leak.
  - **The HTTP suite could not prove the guard** (the service refuses the same callers), so a mutation test was used: `filter(() => false)` left all six HTTP tests green, which is why `require-permission.test.ts` exists. With the mutation the two permission unit tests fail; without it they pass.
  - **Deferred, visibly:** the plan's "technician 404 on an unassigned work order" and "resident cannot read another resident's request" need P5/P6 tables. The middleware and the 404 rule are in place and proved against tenants; those two tests land with their modules.

### P3-T10 — Auth UI

- **Status:** ✅ done 2026-11-27
- **Files:** `apps/web/src/features/auth/{login-page,register-page,verify-email-page,forgot-password-page,reset-password-page,pending-page,join-page,auth-layout,api-error-message,auth-api,use-session,require-auth}.tsx|ts`, `apps/web/src/lib/{http,form-draft}.ts`, `apps/web/src/components/layout/user-menu.tsx`, `apps/web/src/app/router.tsx`, `apps/web/src/i18n/locales/{ar,en}.json`, `apps/web/src/features/auth/auth-flow.test.tsx`
- **Deliverable:** login, register, verify-email, forgot/reset password, pending-approval, and join-organization (search + request, or create a tenant) screens; session-aware guard; error copy mapped from API codes; drafts restored after a session expiry (edgeCases Q6); route-level code splitting preserved.
- **Tests:** a refused password shows the translated reason; sign-in returns to the interrupted page; registration goes to the confirmation screen (and a taken address keeps the form); the two verification outcomes; the pending screen offers no work; the join draft survives a remount; search → request succeeds.
- **Verify:** `pnpm -C apps/web test` → 99 passing (10 new) · `tsc --noEmit` · `eslint` · `vite build`.
- **As built:** 10 tests, web suite **99**, repo **406**.
  - **Errors are translated by code**, never by rendering the server's Arabic prose on an English page (`api-error-message.ts`).
  - **`?next=` accepts same-origin paths only** — an open redirect after a real sign-in is exactly the kind of bug a portfolio reviewer looks for.
  - **A failed `/auth/me` is an error, not an anonymous user**: only 401 becomes `null`, so an API outage shows a message instead of a sign-in form.
  - **`/pending` and `/join` sit outside `/app`** because the guard exists to redirect that very state; each bounces the states it cannot serve.
  - **`UserMenu` is real**: the signed-in name and a working sign-out replaced the P2 placeholder, and the now-dead `placeholder.login.note` copy was deleted rather than left behind.
  - **Tests stub `fetch`, not the api module**, so the URL, the cookie flag, and the code→copy mapping are all covered.

### Phase 3 — Exit verification

```bash
pnpm -C packages/db test tenant          # 9 isolation tests
pnpm -C packages/shared test permissions # deny-wins
pnpm -C apps/api test
pnpm -C apps/web test
```

**Definition of Done:** a real user can register, verify, be approved into an organization, log in, and reach the shell; every protected endpoint resolves tenant from the session; RLS suite proves isolation including pooled-connection reuse and composite FKs; sessions revoke immediately.

---

# Phase 4 — Properties, Buildings, Units, Assets

**Objective:** the physical hierarchy and its people, with soft delete and partial uniques.

### P4-T1 — Property hierarchy schema

- **Status:** ✅ done 2026-11-28
- **Files:** `packages/db/src/schema/{properties.ts,unit-members.ts,assets.ts}` + migrations `0007` (tables) and `0008_property_isolation` (RLS)
- **Deliverable:** `properties` (tenant_id, name, code, address, city, deleted_at), `buildings` (property_id, composite FK), `units` (building_id, label, floor, bedrooms, status), `unit_members` (unit_id, member_id, relation `owner|tenant|occupant`, is_primary), `assets` (unit_id?, property_id, category, name, serial, installed_at, status `active|retired`), all tenant-scoped with composite FKs and partial unique indexes (`properties(tenant_id, code) WHERE deleted_at IS NULL`).
- **Tests:** duplicate code in the same tenant rejected, allowed after soft delete; duplicate code across tenants allowed; moving a unit to another building keeps its id; deleting a property with open requests soft-deletes only the property (edge Q31).
- **Verify:** `pnpm -C packages/db test properties` → 4 passing.
- **As built:** **26 tests**, db suite **94**, repo **432**.
  - `properties` also has `properties_code_format` (CHECK, same shape as an org slug) so a code that ends up in exports cannot contain spaces; buildings are unique per `(tenant, property, name)` while live; units unique per `(tenant, building, label)`; assets unique per `(tenant, serial)` while live.
  - `unit_members.member_id` references **`organization_members(tenant_id, id)`**, not `users.id` — a global user id would prove the account exists, not that the person belongs to this tenant (ruling in `project.md` §6).
  - One primary member per unit is a **partial unique index** (`WHERE is_primary`) rather than a service rule; the same resident can hold several units (edge Q35).
  - `properties.timezone` omitted deliberately: the organization already carries the IANA zone SLA and reports use (R8).
  - `assets` carries both composite FKs it can; the `unit ∈ property` invariant has no SQL expression without duplicating `property_id` on `units`, so it is service-enforced and tested in P4-T3.
  - The plan's fourth test ("deleting a property with open requests") needs `maintenance_requests` (P5) and lands there.
  - `drizzle.config.ts` now loads the workspace `.env`, so `pnpm generate` no longer needs an exported `DATABASE_URL`.

### P4-T2 — Property/unit API

- **Status:** ✅ done 2026-11-28
- **Files:** `apps/api/src/modules/properties/{service,routes}.ts`, `apps/api/src/lib/cursor.ts`, `packages/contracts/src/properties.ts`, `apps/api/src/openapi/paths/properties.ts`
- **Deliverable:** list (cursor pagination, search, `includeDeleted` for managers), create, update, soft delete, restore (with partial-unique conflict → `409 RESTORE_CONFLICT`, edge Q98); nested buildings/units; unit detail with members and assets; `request.create_on_behalf` respected when creating on an unoccupied unit (edge Q33).
- **Tests:** a resident cannot create a property (`403`); manager creates property→building→unit; cursor pagination returns stable pages across inserts; restore conflict returns 409 with the conflicting field.
- **Verify:** `pnpm -C apps/api test properties` → 5 passing.
- **As built:** **14 tests**, api suite **245**, repo **456**; 17 operations across properties, buildings, units, and unit members.
  - **A red test found a real hole:** the cross-tenant detail test answered `200`, because the api suite's connection is a superuser and superusers bypass RLS even under `FORCE`. Every id lookup now also carries an explicit `tenant_id` predicate; RLS remains the second wall.
  - Cursor pagination is **keyset** on `(created_at, id)` with an opaque base64url cursor, validated on the way in (`400` rather than a cast error). 7 unit tests for the cursor.
  - Restore conflicts name the field (`details[0].path = 'code'`), so the person knows what to change rather than only that it failed.
  - `includeDeleted` is refused with `403` for a caller without `property.manage` instead of being silently filtered.
  - Unit members take a **membership** id; `isPrimary: true` demotes the previous primary in the same transaction, and the unit's `occupied`/`vacant` status is maintained on link/unlink.
  - The router is mounted **after** `/organizations` on purpose: its prefix would otherwise swallow `/organizations/search`.
  - `request.create_on_behalf` is not applied here — there is no request yet; it lands in P5 with the request module (ruled in `project.md` §6).

### P4-T3 — Assets API

- **Status:** ✅ done 2026-11-28
- **Files:** `apps/api/src/modules/assets/{service,routes}.ts`, `apps/api/src/openapi/paths/assets.ts`, `packages/contracts/src/assets.ts`, `apps/api/test/helpers/tenant-flow.ts`
- **Deliverable:** CRUD, retire (hidden from new-request pickers, visible on history — edge Q37), maintenance history stub returning requests linked to the asset.
- **Tests:** retired asset excluded from the picker query; retire keeps existing links; history returns the linked requests.
- **Verify:** `pnpm -C apps/api test assets` → 3 passing.
- **As built:** **8 tests**, api suite **255**, repo **471**. Six operations.
  - The rule the schema cannot express — `unit.property_id = asset.property_id` — is enforced in one helper and answers `400` naming `unitId`; a unit in another tenant answers `404`. Proved by **mutation**: neutering the check failed exactly that test.
  - Retire is `POST /assets/:id/retire`, refusing a second press with `409 ILLEGAL_TRANSITION` rather than answering 200 twice.
  - `history` shipped as a typed empty array with a note that P5 would fill it. **That promise was collected in the P6 review** (P5 and P6 had shipped around it): `GET /assets/:id` now returns the asset's own requests, newest 20, all statuses, tenant-scoped, with migration `0016_request_asset_index.sql` adding `(tenant_id, asset_id, created_at)` — the read without it scans the tenant's whole request table. The api test files three real requests through the resident flow and asserts the lift's history holds exactly its own two, newest first.
  - Shared test plumbing extracted to `test/helpers/tenant-flow.ts`; the properties suite now uses it too.
  - **The live walk-through caught a missing wire** (`AssetService` was never added to `server.ts`, and every test built its own app): fixed, and the phase exit now includes a live pass.

### P4-T4 — Properties UI

- **Status:** ✅ done 2026-11-28
- **Files:** `apps/web/src/features/properties/{properties-page,property-detail-page,unit-detail-page,properties-api,use-properties,properties.test}.{tsx,ts}`, `apps/web/src/components/ui/dialog.tsx`, router, locales
- **Deliverable:** properties table (TanStack Table: sort, filter, search, pagination), property detail with buildings/units tree, unit detail with members and assets, create/edit dialogs (RHF+Zod), soft-delete with undo toast, empty/loading/error states.
- **Tests:** table renders rows from MSW fixtures; filter by city narrows results; create dialog submits and invalidates the query; empty state shows the translated message.
- **Verify:** `pnpm -C apps/web test properties` → 4 passing.
- **As built:** **5 tests**, web suite **104**, repo **471**.
  - `fetch` is stubbed, not the api module, so the URL, the `credentials: 'include'`, the query parameters, and the invalidation are all exercised.
  - Search and city filtering go to the **server** (`q`/`city`), and paging is `useInfiniteQuery` over the cursor — a client-side filter on a paginated list would only search the loaded page.
  - Delete is undone, not confirmed: the row disappears and a toast offers Undo, which surfaces `RESTORE_CONFLICT`.
  - Errors are a state with a retry, not an empty list; the test uses a no-retry client so the error path is reachable (the production retry policy has its own tests).
  - Two new routes (`/app/properties/:propertyId`, `/app/units/:unitId`) and four catalogue groups in both languages, kept honest by the parity and no-English-in-Arabic tests.

**The assets screen was missed here and built in the P6 review.** P4-T4 delivered the property hierarchy, and `assets-page.tsx` stayed a `Placeholder` that told every user "delivered in phase P4" while the API it needed had already shipped in P4-T3. It now has a real inventory screen (`features/assets/`): server-side search, status filter, cursor "load more", create dialog bound to a property, retire per row, property names resolved from the cached property list, and five tests. This is the kind of gap an audit finds and a green build does not.

### Phase 4 — Exit verification

`pnpm -C packages/db test && pnpm -C apps/api test && pnpm -C apps/web test` → green; manual: manager creates a property, two units, links a resident, adds an asset.

**Verified 2026-11-28:** db **94** · api **255** · web **104** · shared **18** (471) · `pnpm -r typecheck` ✓ · `pnpm -r lint` ✓ · `pnpm -r build` ✓ · `prettier --check` ✓ · live 15-step walk-through on the compose stack: register → verify from Mailpit → login → tenant → property → building → unit → link member → create asset → retire → picker excludes it → unit detail (occupied, 1 member, 1 asset) → property detail (1 building, 1 unit) → soft delete → unit still readable.

---

# Phase 5 — Maintenance Requests (vertical slice, part 1)

**Objective:** a requester can create a categorized request with photos and follow its timeline; staff can triage.

### P5-T1 — Categories (hierarchical)

- **Status:** ✅ done 2026-11-28
- **Files:** `packages/db/src/schema/categories.ts`, `packages/contracts/src/categories.ts`, `apps/api/src/modules/categories/{service,routes}.ts`, `apps/api/src/openapi/paths/categories.ts`, migrations `0009` (table) + `0010` (RLS + `category.manage`)
- **Deliverable:** `maintenance_categories` (tenant_id, parent_id, name_ar, name_en, default_priority, sla_policy_id, sort, is_disabled); depth limit 3; disabling cascades to the subtree for selection but not to history (edge Q44).
- **Tests:** third-level category rejected as `400 DEPTH_EXCEEDED`; disabling a parent hides children from the picker; existing requests keep their category; default priority propagates to the request form.
- **Verify:** `pnpm -C apps/api test categories` → 4 passing.
- **As built:** **6 API tests + 4 schema tests**, repo **493**.
  - Depth is **three levels** (root → child → grandchild); a fourth answers `400 DEPTH_EXCEEDED`. A re-parent is checked against the moved **subtree's** height, not just the node, and a move under one's own descendant is refused as a cycle.
  - `effectiveDisabled` is computed on read (node or any ancestor) rather than copied onto children — a copied flag is the thing that drifts.
  - No `DELETE`: disabling is the operation (E44). `sla_policy_id` is **omitted until P7**, when the policy table exists.
  - New permission **`category.manage`** in the catalog (a new tenant's `org_admin` gets 19 grants); three assertions that pinned 18 were updated to 19.
  - OpenAPI models the tree as three explicit components (`CategoryNode` → `CategoryNodeBranch` → `CategoryNodeLeaf`), because a recursive Zod schema cannot be generated.
  - **Fixed while testing:** modules sharing `/organizations/:organizationId` are now mounted only when configured — the previous `unconfiguredModule` fallback answered 500 for every sibling module's routes.

### P5-T2 — Requests schema + status machine

- **Status:** ✅ done 2026-11-28
- **Files:** `packages/db/src/schema/requests.ts`, `packages/db/src/request-code.ts`, `packages/shared/src/request-status.ts`, migrations `0011` (tables) + `0012` (RLS), factories + two suites
- **Deliverable:** `maintenance_requests` (tenant_id, code `REQ-000123` per tenant, property_id, building_id_snapshot, unit_id, category_id, asset_id?, requester_id, title, description, status, priority, source `web|staff`, is_emergency, closed_at, reopen_count, cancelled_reason, version, deleted_at); composite FKs to unit/category/asset; timeline-ready `activity_events`, `request_comments` (visibility `public|internal`), `request_attachments`, `related_requests`.
- **Deliverable (logic):** explicit transition table `assertTransition(from, to, actor)` — illegal transitions throw `409 ILLEGAL_TRANSITION`; `Resolved→In Progress` allowed for managers only with a reason.
- **Tests:** each legal edge passes; illegal edges throw; `Resolved→In Progress` as technician throws, as manager requires a reason; request code is sequential per tenant and never reused.
- **Verify:** `pnpm -C packages/db test requests` + `pnpm -C packages/shared test request-status` → 8 passing.
- **As built:** **8 db tests + 26 status-machine tests**, repo **527**.
  - The machine is a table, not a chain of `if`s: `canTransition`, `assertTransition`, `nextStatuses`, `isTerminalStatus`, `transitionRequiresReason`. Every edge is asserted for a manager, and the same edge for the other two actors.
  - **`closed` is settled, not terminal** (reopenable inside the window, which the service checks against `closed_at`); `rejected`/`cancelled` are final; a technician cannot close (Q23).
  - `requester_member_id` is a **membership**, not a user (composite FK).
  - `building_id_snapshot` is history, deliberately not a foreign key.
  - `request_counters` + `nextRequestCode()` give an atomic per-tenant series that **never reuses** a number.
  - `request_attachments` ties `request_id` to `status` with a CHECK, so a pending upload cannot be "attached" and an attached one cannot be orphaned.
  - **Found while migrating:** `assets` was missing `UNIQUE (tenant_id, id)` that its new inbound FK requires; and regenerating after the failed migration needed the stale snapshot deleted too, or drizzle-kit emits only the remaining delta.

### P5-T3 — Request create/list API

- **Status:** ✅ done 2026-11-28
- **Files:** `packages/contracts/src/requests.ts`, `apps/api/src/modules/maintenance/{service,routes}.ts`, `apps/api/src/openapi/paths/requests.ts`, `apps/api/src/modules/organizations/service.ts` (grants), `packages/shared/src/permissions.ts` (baseline grants)
- **Deliverable:** `POST /maintenance-requests` (creates + activity event + SLA placeholder, rate-limited per user — edge Q39), `GET /maintenance-requests` (cursor, filters: status, priority, category, unit, property, requester, date range; residents restricted to `view_own`), `GET /maintenance-requests/:id`, `PATCH /:id` (edit with before/after activity events; edits stop at `Resolved` — edge Q41), `POST /:id/cancel` (reason from the predefined list; non-completed child work orders cancelled — edge Q42), `POST /:id/reopen` (within 7 days of `closed_at` — edge Q43), `POST /:id/related`.
- **Tests:** resident creates and sees only their own; manager sees all in tenant; edit after `Resolved` → 409; reopen within window succeeds and increments `reopen_count`, outside window → `409 REOPEN_WINDOW_EXPIRED`; cancel with an invalid reason → 400; 6 creates in a minute → 429.
- **Verify:** `pnpm -C apps/api test maintenance-requests` → 7 passing.
- **As built:** **8 tests**, api suite **283**, repo **537**; 7 operations + 12 models documented.
  - Visibility is applied before any filter, so a resident's `requesterId` can only narrow; another resident's id answers `404`.
  - `cancel`/`reopen` go through `assertTransition` with an actor derived from permissions; cancel reasons come from the fixed vocabulary (`400` otherwise); reopen is measured from `closed_at` and increments `reopenCount`.
  - `PATCH` refuses a settled request (`409 ILLEGAL_TRANSITION`), refuses a stale `version` (`409 STALE_VERSION`), and writes nothing when nothing changed.
  - Creation is limited to **5 per minute per member** (`429 RATE_LIMITED`), keyed on the membership.
  - **Ruling that changed P3:** `resident`/`employee` now ship baseline grants (`request.create`, `request.view_own`, `request.cancel`) and tenant creation seeds every role's grants — a tenant that never opens the role editor must still be able to take a request.
  - Resolution and closing are **not** in this task: the routes that produce `resolved`/`closed` arrive with P6's status aggregation; recorded in `project.md` §6.

### P5-T4 — Attachments: presign, validation, cleanup

- **Status:** ✅ done 2026-11-28
- **Files:** `apps/api/src/lib/{image-signature,storage}.ts`, `apps/api/src/modules/attachments/{service,routes}.ts`, `packages/contracts/src/attachments.ts`, `apps/api/src/openapi/paths/attachments.ts`
- **Deliverable:** `POST /uploads/presign` (image MIME allowlist, ≤5 MB, returns a pending upload row + URL); `POST /requests/:id/attachments` (attaches a pending upload owned by the caller); server-side **magic-byte** verification (edge Q68); EXIF strip + HEIC→JPEG in the worker (edge Q66/Q69); `GET /attachments/:id/url` (5-min presigned, authorization first — edge Q71); 24 h TTL cleanup job for orphans (edge Q67).
- **Tests:** declared `image/png` with JPEG bytes → `400 INVALID_FILE_TYPE`; attaching another user's pending upload → 404; URL shorter than 5 min TTL; cleanup job deletes only expired pending rows and their objects.
- **Verify:** `pnpm -C apps/api test attachments` → 4 passing.
- **As built:** **4 API tests + 3 storage + 7 signature**, repo **553**.
  - Bytes go **through the API**, not straight to storage: the magic-byte check must happen before anything is kept. Downloads use a signed 5-minute URL because an `<img>` has no cookie.
  - The detected type must equal the declared one, and the _detected_ type is what gets stored.
  - HEIC/SVG/GIF are refused until the P8 worker can convert/strip; the error names the accepted types.
  - `purgeExpired()` sweeps tenant by tenant (directory-driven) so RLS applies; only `pending` rows past 24 h lose their bytes.
  - The raw download route is deliberately undocumented (binary), and a test asserts it stays out of the document.
  - **Deviation:** the driver lives in `apps/api/src/lib` because `packages/shared` is bundled into the browser and cannot import `node:fs` (ruling in `project.md` §6).

### P5-T5 — Comments, internal notes, activity timeline

- **Status:** ✅ done 2026-11-28
- **Files:** `apps/api/src/modules/maintenance/{comments,activity}.ts`, `packages/contracts/src/requests.ts` (comment + activity schemas), `apps/api/src/openapi/paths/requests.ts`
- **Deliverable:** `POST /requests/:id/comments` with visibility; internal notes invisible to residents **and** to vendors (edge Q24/Q78) including in realtime payloads; `GET /requests/:id/activity` (cursor, newest first); activity events recorded for create/status/priority/assignment/comment/attachment/SLA.
- **Tests:** resident never receives an internal note (list + detail + event stream); vendor query strips internal notes; activity ordering is stable; each mutation writes exactly one event.
- **Verify:** `pnpm -C apps/api test maintenance-comments` → 4 passing.
- **As built:** **4 tests**, api suite **303**, repo **557**; three operations + six models documented.
  - Internal visibility is decided by one predicate, `isStaff` = `request.view_all || workorder.update_status`, used by the comment list, the timeline, and note creation — the three cannot disagree. A vendor holds neither.
  - The comment filter is a **query** filter, not a post-filter: a resident never selects an internal row.
  - An internal note's timeline event is **omitted** for non-staff (not shown as "internal note added"), and the event never carries the body.
  - Events recorded here: `created`, `updated` (before/after), `status_changed` (reason), `comment` (id + visibility), `related`. `attachment`/`assignment`/SLA events arrive with their modules (P6/P7).
  - **The vendor assertion is deferred to P6**, when a vendor can see the work orders they are assigned — today a vendor cannot read the request at all, so the interesting case cannot be constructed without inventing an access rule.

### P5-T6 — Requests UI

- **Status:** ✅ done 2026-11-28
- **Files:** `apps/web/src/features/requests/{requests-page,request-detail-page,request-form,requests-api,use-requests,requests.test}.{tsx,ts}`, `components/domain/status-badge.tsx` (`cancelled` + exported labels), router, locales, `apps/api/src/modules/attachments/*` (list endpoint)
- **Deliverable:** list (table + saved filters + URL state per `web-design-guidelines`), create form (location picker, category tree, priority suggestion, photo dropzone ≤5, draft persistence), detail page (header with status/priority badges + SLA slot, description, attachments gallery, comments with internal/public tabs, activity timeline), emergency short flow (location + description + photo, priority `Critical` suggested — edge Q40), related-requests linking.
- **Tests:** create form blocks submission without a category; dropzone rejects a 6th image and files >5 MB; resident sees no internal tab; switching language mid-form preserves values; detail renders the timeline in order.
- **Verify:** `pnpm -C apps/web test requests` → 5 passing + manual create-with-photo against the API.
- **As built:** **5 tests**, web suite **109**, repo **562**.
  - Filters live in the URL, so a filtered queue is a shareable link and Back works.
  - Photo validation (count, type, size) happens **before** the request is created — otherwise a rejected sixth image leaves a request with no evidence.
  - Drafts are saved per keystroke and cleared on success (edge Q6).
  - The internal tab is rendered only for staff; the server filters anyway, this just avoids an empty tab.
  - `statusLabel`/`priorityLabel` exported from the badge module so filters and badges cannot disagree; the missing `cancelled` state was added (the compiler caught it).
  - **Not built here:** the emergency short flow is a checkbox on one form rather than a second screen, there is no drag-and-drop (`react-dropzone` not installed), and the form picks a property rather than a unit (no units-by-property endpoint). Each is recorded in `project.md` §6. Related-request linking has an API but no UI control yet.

### Phase 5 — Exit verification

`pnpm -C apps/api test && pnpm -C apps/web test` green; manual: resident raises a request with 2 photos → manager sees it, edits the description (timeline shows before/after) → adds an internal note (invisible to resident).

**Verified 2026-11-28:** db **106** · api **303** · web **109** · shared **44** (**562**) · `pnpm -r typecheck` ✓ · `pnpm -r lint` ✓ · `pnpm -r build` ✓ · `prettier --check` ✓ · live run on the built server: request created with the category's `high` priority, one photo uploaded through presign→PUT→attach (detected `image/png`), signed download `200` with the exact byte count, a tampered signature `403`, an internal note stored, and the timeline newest-first. **Honest gap:** the manual pass used **one** photo rather than the two the plan names, and the resident-vs-internal check was asserted by tests rather than clicked through in a browser.

---

# Phase 6 — Work Orders, Assignment, Technician Workspace, Kanban

**Objective:** complete the vertical slice — manager assigns, technician works, request resolves.

### P6-T1 — Work order schema

- **Status:** ✅ done 2026-11-28
- **Files:** `packages/db/src/schema/work-orders.ts`, migrations `0013` (tables) + `0014` (RLS), factories + suite
- **Deliverable:** `work_orders` (tenant_id, request_id, title, status, scheduled_at, started_at, completed_at, version for optimistic locking, deleted_at), `work_order_assignments` (work_order_id, member_id, role `lead|helper`, assigned_at, responded_at, unassigned_at), `work_order_tasks` (position, label, done, done_by, done_at), `work_logs` (work_order_id, author_id, minutes, note, created_at), composite FKs.
- **Tests:** two assignments (lead+helper) allowed; duplicate user on the same order rejected; composite FK blocks a cross-tenant assignment.
- **Verify:** `pnpm -C packages/db test work-orders` → 3 passing.
- **As built:** **5 tests**, db suite **111**, repo **575**.
  - `member_id`, not `user_id`: the composite FK proves the assignee belongs to this tenant (same reasoning as unit members and requesters).
  - The partial unique index is on **live** assignments (`unassigned_at is null`), so unassigning then reassigning the same person keeps both rows — the test asserts exactly that.
  - Two invariants are CHECKs, not service code: `completed` requires `completed_at`, and a done task requires an actor and a time.
  - `work_logs.minutes` is capped at 1440: a 40-hour entry is a typo that would corrupt every workload sum.

### P6-T2 — Request status aggregation

- **Status:** ✅ done 2026-11-28
- **Files:** `packages/shared/src/work-order-aggregation.ts` (+ suite, exported from the package index)
- **Deliverable:** pure function mapping child statuses to the request status per a documented table: all `completed` → `Resolved`; any `in_progress` → `In Progress`; any `waiting_parts` → `Waiting for Parts`; none started but assigned → `Assigned`; no work orders → request keeps its triage status. Writes an activity event when the derived status changes.
- **Tests:** the full truth table (9 combinations) incl. mixed waiting/in-progress → `Waiting for Parts` wins; empty set is a no-op.
- **Verify:** `pnpm -C packages/shared test work-order-aggregation` → 10 passing.
- **As built:** **8 tests** including a 15-row truth table and an order-independence check; shared suite **52**.
  - Returns `null` rather than a status when nothing is implied (no work orders, or all cancelled) — the service then writes nothing instead of echoing a value back, which is what makes "no change" expressible.
  - The event writing named in the deliverable needs the API layer (P6-T3), where the derived status is persisted and a `status_changed` event is appended only when the value actually changed.

### P6-T3 — Work order API and assignment

- **Status:** ✅ done 2026-11-28
- **Files:** `apps/api/src/modules/work-orders/{service,routes}.ts`, `apps/api/src/openapi/paths/work-orders.ts`, `packages/contracts/src/work-orders.ts`, `packages/db/src/schema/memberships.ts` + migration `0015` (availability)
- **Deliverable:** create (one or many per request — Q21), list (filters incl. `mine`, `unassigned`), detail, `PATCH` with **optimistic locking** returning `409 STALE_VERSION` (edge Q49), `POST /:id/assign` (lead/helper, availability warning, per-org open-work-order cap — edges Q50/Q52), `POST /:id/unassign`, `POST /:id/status` (technician transitions; `In Progress` records the SLA response — edge Q59), task CRUD/toggle, work-log create, `GET /me/work-orders`.
- **Tests:** stale version → 409 with the current version; assigning beyond the cap → `409 CAPACITY_EXCEEDED` unless overridden by a manager; unavailable technician → 200 with `warnings[]`; technician starts → request becomes `In Progress`; completing all work orders → request `Resolved`.
- **Verify:** `pnpm -C apps/api test work-orders` → 7 passing.
- **As built:** **7 tests**, api suite **312**, db **111**, shared **52**, web **109** = **584**.
  - `organization_members.availability` (`available|unavailable`) is a column, not a role: leave changes faster than a dispatch board, and the assign route returns `warnings: ["TECHNICIAN_UNAVAILABLE"]` rather than refusing (edge Q50).
  - The cap is `organizations.settings.maxOpenWorkOrdersPerTechnician` (default 10); `overrideCapacity: true` is the manager’s explicit escape (edge Q52).
  - The request status is re-aggregated after **assign** and **status** changes, never on create (an unassigned order implies nothing yet) and never on unassign (no test asserts a rollback, and the dispatcher is mid-decision).
  - SLA response recording is deferred to **P7** with the instance it must attach to (edge Q59); `started_at` and `responded_at` are recorded now so P7 has the facts.
  - `manager` and `technician` now ship baseline grants (dispatch vs execute); `vendor` still ships empty until P10.

### P6-T4 — Auto-assignment

- **Status:** ✅ done 2026-11-28
- **Files:** `apps/api/src/modules/work-orders/auto-assign.ts` (+ unit suite), service `autoAssign`, `POST /work-orders/:id/auto-assign`, `settings.autoAssignWorkOrders` on create
- **Deliverable:** candidate scoring by category skill match, active workload, availability, and same-property affinity; deterministic tie-break by user id; returns candidate or `null`; on `null` the order stays unassigned + managers notified + appears in the unassigned queue (edge Q51). Offer `POST /:id/auto-assign` and an org setting to auto-apply on creation.
- **Tests:** picks the least-loaded eligible technician; excludes unavailable and over-capacity; deterministic across shuffled input; returns null when nobody is eligible and does not throw.
- **Verify:** `pnpm -C apps/api test auto-assign` → 4 passing.
- **As built:** **4 unit tests + 1 HTTP test**, api suite **317**, repo **589**.
  - **Skill matching is not implemented, and not faked.** There is no technician-skills model yet; ranking is availability → least open orders → same-property affinity → lowest member id. A skills table would be a P10 product decision, not a sort key invented here.
  - Eligibility is permission-based (`workorder.update_status` evaluated with deny-wins), not role-name-based, so a custom role that can execute work is a candidate.
  - `null` is a 200 with `assignedTo: null` and a `work_order_auto_assign_failed` event (`NO_ELIGIBLE_TECHNICIAN` / `NO_ACTIVE_MEMBERS`); P8 turns the event into the dispatcher notification.
  - `settings.autoAssignWorkOrders === true` applies the same function on creation; failure never blocks the create.

### P6-T5 — Technician workspace UI

- **Status:** ✅ done 2026-11-28
- **Files:** `apps/web/src/features/work-orders/*`, `src/features/technician/*`
- **Deliverable:** “My work” list grouped due/overdue/in-progress; work order detail with task checklist, status actions, work log form (minutes + note), photo upload, SLA slot; mobile-first responsive layout (Q43); guarded actions by permission.
- **Tests:** technician sees only assigned orders; task toggle persists; status action disabled without permission; log form validates minutes > 0.
- **Verify:** `pnpm -C apps/web test work-orders` → 4 passing.
- **As built:** **4 tests**, web suite **113**, repo **593**.
  - The queue reads `GET /me/work-orders`, not the board with a `mine=true` flag: "what do I do next?" must not depend on a parameter a client can forget.
  - Grouping is a **pure function with an injected clock** (`work-order-grouping.ts`): overdue → in progress (including `waiting_parts`) → scheduled → finished, so the order is testable and never depends on the order the server returned rows in.
  - Rendered as **cards, not a table**: the plan asks for a mobile-first technician layout, and six columns do not survive 390 px.
  - Photos go through the **request's** attachment flow — a work order has no attachment table, and the request gallery is where the evidence is actually looked at.
  - Actions are disabled for a role that cannot work an order; the server remains the authority (403 / 404). The client knows role keys, not permissions — recorded in `project.md` §6.
  - The SLA slot says "arrives with the SLA engine (P7)" rather than showing a plausible invented deadline.
  - The screen was written before its suite and the tests passed first; the mutation run in `project.md` (removing the overdue branch, removing the permission gate) is the substitute for a watched red, and is labelled as such.

### P6-T6 — Kanban board

- **Status:** ✅ done 2026-11-28
- **Files:** `apps/web/src/features/requests/kanban/*`
- **Deliverable:** columns by status with drag-and-drop (`dnd-kit`), optimistic move with rollback on `ILLEGAL_TRANSITION`, column counts, filters shared with the table view, keyboard-accessible alternative (select-move) since a11y is baseline.
- **Tests:** dropping into an illegal column reverts and toasts the translated error; a legal drop updates both the card and the counts; keyboard move works.
- **Verify:** `pnpm -C apps/web test kanban` → 3 passing.
- **As built:** **3 web tests + 2 api tests**, web **116**, api **319**, repo **598**.
  - **The plan's file list was incomplete:** the board could not move anything, because no route applied a status transition (`PATCH` refuses `status`; only `cancel`/`reopen` changed it). Added `POST /maintenance-requests/:id/status` behind `request.assign`, applying the existing status table with the permission-derived actor, optimistic locking, and a `status_changed` event — no new rule, one new door.
  - `cancelled` is excluded from that contract (its own route validates the reason vocabulary) and a closed request answers `ILLEGAL_TRANSITION` pointing at `reopen` (which owns the seven-day window).
  - Every card carries a **status select** as the keyboard path, and every card has a drag handle so links inside the card stay clickable.
  - Moves are **optimistic** and roll back over the whole list snapshot on refusal; the refusal is reported inline (`role="alert"`) rather than by toast.
  - The board drops the `status` filter (its columns are the status axis), caps at the newest 100 rows, and says so on screen.
  - The table moved to `request-table.tsx` so exactly one view fetches.
  - **Honest gap:** the pointer drag itself is not simulated (dnd-kit consumes pointer events jsdom does not produce); the shared `move()` path, the rollback and the drag surface are covered, and the drag needs a browser to verify.

### Phase 6 — Exit verification

Full vertical slice, executed manually and then automated in P12:
register → verify → approved → create request with photos → manager prioritizes → creates work order → assigns lead+helper → technician starts → adds log + photo → completes → request `Resolved` → requester sees the timeline.

`pnpm -r test` green.

**Definition of Done:** the slice works end to end with correct derived status, permissions, and timeline. This is the first demoable milestone.

**Verified 2026-11-28 (phase exit, re-run after the audit):** `pnpm -r test` → exit 0, four packages green (shared 5 files · db 11 · api 36 · web 16) = **603 tests**; five packages `tsc --noEmit` ✓; `eslint --max-warnings 0` ✓; `prettier --check` ✓; `vite build` ✓; `packages/db migrate` ✓.

**Live pass (the part the test runner cannot do):** 18 checks against Postgres + Redis + Mailpit on `127.0.0.1:4000` — register, read the verification link out of Mailpit, verify, login, tenant, property, building, unit, two assets, three requests filed by a resident, asset history (only its own, newest first), the board's list query, a status move, `409 STALE_VERSION`, `cancelled` refused by the contract, the timeline's `status_changed`, retire keeping history and leaving the picker. Then the app in Chromium on `127.0.0.1:5173`: the assets screen listed both rows with resolved property names and Arabic status labels, a retire click sent `POST …/retire → 200` and refetched the list; the board rendered six columns with counts, drag handles and a per-card status select, and a keyboard move sent `POST …/status → 200` and put the card in the assigned column with its count at 1. No console errors.

**Honest gaps — both closed 2026-11-29 (P6/P7 audit).** The **pointer drag** was never exercised (the keyboard select covers the same `move()` path, and dnd-kit's pointer sensors need a human hand), and the technician screens (P6-T5) were not opened in the browser either, only through their tests. A real browser session on the seeded demo tenant has now driven both: a held-button pointer path lifted `REQ-000003` through `PointerSensor` (card `opacity-60`, target column `primary-soft`) across columns with the server confirming `assigned v2`, an illegal drag rolled back with its `role="alert"` refusal, and the technician «مهامي» queue plus a work-order detail ran a checklist tick, a 45-minute log and «إنهاء العمل» end to end — deriving the request to `resolved` with its SLA clock frozen. **The audit also found the P6–P7 defect those gaps had been hiding:** `POST /auth/session/tenant` was unreachable (its `tenantId` body field is exactly what the router-wide `TENANT_IN_BODY` guard refuses), and the work-order surfaces carried no SLA badge at all — both fixed, covered, and mutation-tested. See `project.md` §5.

---

# Phase 7 — SLA Engine

**Objective:** policy-versioned, pause-aware SLA with escalation, dedupe, and recovery from worker downtime.

### P7-T1 — SLA schema and policy versioning

- **Files:** `packages/db/src/schema/sla.ts`
- **Deliverable:** `sla_policies` (tenant_id, name, version, is_active, response_minutes, resolution_minutes, pause_on_hold, pause_statuses[], created_from_id), `sla_instances` (tenant_id, request_id, policy_id, policy_version, started_at, response_due_at, response_met_at, resolution_due_at, completed_at, paused_total_seconds, breached_at, escalation_level, next_check_at). Instances reference the policy **version they started with** (edge Q58).
- **Tests:** editing a policy creates a new version and leaves open instances untouched; an instance stores the version number.
- **Verify:** `pnpm -C packages/db test sla` → 2 passing.

### P7-T2 — Deadline computation (pure)

- **Files:** `packages/shared/src/sla.ts`
- **Deliverable:** `computeDeadlines(startedAt, policy, priorityMultiplier)`, `applyPause(instance, status, now)` accumulating paused seconds, `dueAt` adjusted by paused time; absolute durations in UTC (R8); priority multipliers from the policy (Critical 0.5×, High 0.75×, others 1×, configurable).
- **Tests:** response/resolution math for each priority; pause/resume accumulates exactly; a clock crossing a DST boundary yields the same UTC duration; pausing twice without resuming is idempotent; `completed_at` freezes the deadline.
- **Verify:** `pnpm -C packages/shared test sla` → 6 passing.

### P7-T3 — SLA integration in request/work-order flow

- **Files:** `apps/api/src/modules/sla/{service,repository}.ts` hooks in maintenance + work-order services
- **Deliverable:** instance created on request creation using the category policy (fallback: org default); `In Progress` sets `response_met_at` (assignment alone does not — edge Q59); `Waiting for Parts`/`On Hold` pauses when the policy says so (edge Q56); resolution sets `completed_at`; changing category/priority later does **not** recompute (edge Q45/Q63) but logs an event.
- **Tests:** request creation creates exactly one instance; assignment does not satisfy the response target; `In Progress` does; hold/resume shifts the resolution due date; changing priority mid-flight leaves due dates intact and writes an event.
- **Verify:** `pnpm -C apps/api test sla` → 5 passing.

### P7-T4 — Breach, escalation, dedupe, catch-up

- **Files:** `apps/api/src/modules/sla/{escalation.ts,scan.ts}`, worker job `sla-scan`
- **Deliverable:** periodic scan (60 s) selecting `resolution_due_at <= now() AND completed_at IS NULL`, idempotent breach marking (`breached_at` set once), escalation = notification + priority bump once per level, dedupe key `(instance_id, level)` (edge Q61), already-Critical escalation only sets the flag (edge Q60); **catch-up**: on startup/recovery, process all overdue instances in one pass and record detection-vs-deadline delta (edge Q57).
- **Tests:** scanning twice produces one breach and one notification; escalation to Critical then further breach adds no priority change; catch-up over 50 overdue instances marks all in a single pass without duplicates; worker payload with a bad tenant → dead-letter + no DB write (R15).
- **Verify:** `pnpm -C apps/api test sla/escalation` + worker test → 4 passing.

### P7-T5 — SLA UI

- **Files:** `apps/web/src/features/sla/*`
- **Deliverable:** SLA badge (on track / at risk / breached) with icon+text; overdue queue page; policy settings page (list versions, create new version, activate); breach indicator in request/work-order lists.
- **Tests:** badge states map from data; breached rows are filterable; policy edit creates a version and shows it as inactive until activated.
- **As built (P6/P7 audit):** the _"breach indicator in request/work-order lists"_ half was missing from every work-order surface. `workOrderSummarySchema.sla` and `workOrderRequestContextSchema.sla` are now nullable **optional** (present = tracked, `null` = no covering policy, absent = not asked), the work-order list resolves them with **one** page-batched `badgesFor` query keyed on `requestId`, and the detail uses `badgeFor`. Rendered on the technician card and on the detail's request card.
- **Verify:** `pnpm -C apps/web test sla` → 3 passing.

### Phase 7 — Exit verification

`pnpm -C packages/shared test sla && pnpm -C apps/api test sla && pnpm -C apps/web test sla`; plus a scripted clock test showing a request breaching and escalating once.

### Phase 7 — As built

Shipped as specified, with four deviations worth naming because each one is a
decision the plan could not have made in advance:

1. **`pause_on_hold` became `pause_statuses text[]`.** The plan lists both a boolean
   and an array; one column makes the pair impossible to contradict. A CHECK keeps
   the vocabulary closed (`<@ array['waiting_parts']`).
2. **The scan lives in `packages/db`, not `apps/api`.** The worker must not import
   `apps/api` — the same reason `request-code.ts` already sits there. `apps/api`'s
   `modules/sla/scan.ts` is a one-line re-export so API callers import from their own
   module, and the escalation ladder is exercised by both processes from one source.
3. **The escalation ladder is bounded at three levels** (`response_missed` →
   `resolution_missed` → `repeat_breach`), with a 4-hour repeat cooldown. The plan
   said "once per level" without saying how many levels or what happens on the
   fourth breach; unbounded escalation would have produced a notification every scan
   (every minute) for as long as a request stayed late.
4. **The overdue queue selects on the pause-adjusted deadline, not `next_check_at`.**
   Found live: the first implementation filtered on the scanner cursor, so a breach
   _disappeared_ from the queue the moment the scanner escalated it. `next_check_at`
   is the scanner's private cursor; lateness belongs to the deadlines.

Also fixed during the phase, all found by opening the product rather than by running
its tests:

- **The SLA screens had no navigation entry** — both pages worked and were reachable
  only by typing the URL. `nav-items.ts` gained `visibleTo` + `navItemsFor()`.
- **The plan's "breach indicator in request/work-order lists" was never built.** The
  badge moved onto `requestSummarySchema` (optional: absent means "not resolved",
  `null` means "no policy") and is rendered in the table and on the board card, one
  batched query per page instead of one per row.
- **Eleven activity event types and nine reason codes rendered as raw identifiers**
  (`sla_escalated`, `work_order_created`, `response_missed`, …), because the timeline
  calls `t('requests.event.' + type, { defaultValue: type })` and neither the event
  types nor the reasons were in the catalogue. `screens.test.ts` now reads the API
  source for the event types and the `EscalationReason` union for the reasons, so a
  new one fails the suite instead of leaking a slug. The same pass found
  `requests.noComments` missing outright (a pre-existing P5 bug), now covered by a
  literal-key scan of every `.tsx`.

---

# Phase 8 — Notifications, Email, Realtime, Worker

**Objective:** asynchronous, tenant-safe, idempotent side effects.

### P8-T1 — Queue infrastructure and worker loop

- **Files:** `apps/worker/src/{main.ts,queues.ts,processors/*}`, `apps/api/src/lib/queue.ts`
- **Deliverable:** BullMQ queues `email`, `notifications`, `sla`, `reminders`, `cleanup`, `exports`, `attachments`; worker with graceful shutdown, concurrency per queue, retry/backoff, dead-letter queue; every processor validates its payload with Zod **before** any DB access and runs inside `withTenant()`.
- **Tests:** a job with a missing tenant id lands in the dead-letter queue and emits a Sentry event; a retried job is idempotent via its key; SIGTERM drains in-flight jobs.
- **Verify:** `pnpm -C apps/worker test` → **48 passing / 9 files** (2026-11-30 audit; payload validation, retry/backoff classification, dead-letter, idempotent claim, scan retry, graceful drain) · `packages/db` claim tests → 6 passing.
- **Status:** ✅ done 2026-11-29 — 14 worker tests (3 files) + 6 db integration tests for the claim;
  evidence in `project.md` §5. Notes: payload contracts live in `@fixflow/contracts` (both sides
  parse them; a type in only one process would be a comment); idempotency is a `processed_jobs`
  claim committed in the **same transaction** as the work, keyed on `(tenant, queue, job)`;
  handlers exist for `cleanup` only — `email` needs the P8-T2 driver and `notifications` needs the
  P8-T3 table, so those queues stay declared-but-unconsumed rather than stubbed.

### P8-T2 — Email driver and templates

- **Files:** `packages/shared/src/email/*`, `apps/api/src/modules/notifications/templates/*`
- **Deliverable:** `MailDriver` (`smtp` for Mailpit, `resend` for prod); bilingual templates (verification, reset, invitation, assigned, status change, SLA alert, export ready) rendered in the recipient's `locale` (edge Q74); idempotency key `(event, recipient, entityId, version)` (edge Q75); bounce handling marks `invalid_email` and stops sending (edge Q72).
- **SDK and a development mailbox (2026-12-04):** the Resend path now uses the official `resend` SDK (^6.41.0) instead of hand-rolled `fetch`, and **outside production every outgoing message is redirected to `DEV_TEST_EMAIL` with a `[DEV] ` subject prefix** (`apps/worker/src/mail/redirect.ts`). `MAIL_FROM` defaults to `FixFlow Dev <onboarding@resend.dev>`, the key is read only from the environment (`.env` is gitignored; `.env.example` carries empty placeholders), and the client is injectable so tests never reach the network. `pnpm -C apps/worker mail:smoke` sends one real message through the same driver to prove the key and the sender. Details in `project.md` §34.
- **Tests:** rendering AR and EN templates changes direction and copy; the same idempotency key sends once; a bounced address flips the flag and suppresses further sends.
- **Verify:** `pnpm -C apps/api test notifications/email` → 3 passing + a real email visible in Mailpit during a manual run.
- **Status:** ✅ done 2026-11-29 — 4 API tests for the producer, 92 shared tests (the catalogue is
  rendered in both languages and every template is checked), 29 worker tests (bounce → flag →
  suppress, transient retry, Resend failure classification, transport selection) and 130 db tests
  (the tenantless claim); migrations `0021` + `0022` applied. **Live:** register → the worker
  rendered and delivered through Mailpit — Arabic subject with `lang="ar" dir="rtl"`, the link
  verified `200` and replayed `410`; an English account produced `lang="en" dir="ltr"`; deleting
  the BullMQ job and re-adding the same id logged `job already processed; skipping retry` and sent
  nothing. Notes: rendering moved to `@fixflow/shared` (the worker owns delivery, so the producer
  sends a template name and its variables, not a finished body); auth email is the one payload
  whose `tenantId` may be `null`, and migration `0022` gives it a claim slot that no tenant context
  can reach. **Not in this task:** asynchronous provider bounce webhooks — a synchronous 5xx or a
  Resend rejection flips `users.email_invalid`; displaying that flag to admins belongs to the P10
  member list.

### P8-T3 — In-app notifications and preferences

- **Files:** `packages/db/src/schema/notifications.ts`, `apps/api/src/modules/notifications/*`
- **Deliverable:** `notifications` (recipient, type, payload, read_at) and `notification_preferences` (user, event type, channel `email|in_app`); list/unread-count/mark-read endpoints; email debounced per request (batch window) while in-app is immediate (edge Q76).
- **Tests:** per-event opt-out suppresses only that channel; rapid changes on one request produce one batched email but N in-app rows; unread count matches rows.
- **Verify:** `pnpm -C apps/api test notifications` → **17 passing** (2026-11-30 audit; includes cross-user preference isolation, cursor paging at a shared millisecond, duplicate-event dedupe, and a post-commit Redis outage) · `pnpm -C apps/worker test processors/notifications` → 8 passing · live: the worker sent one Arabic RTL digest and one English LTR digest through Mailpit, and replaying the same digest job did not send a second mail.

### P8-T4 — Socket.IO with tenant rooms

- **Files:** `apps/api/src/realtime/*`, `packages/shared/src/realtime.ts`, `packages/contracts/src/realtime.ts`, `apps/worker/src/realtime.ts`, `apps/web/src/lib/socket.ts`
- **Deliverable:** Socket.IO server with the Redis adapter; auth via a one-time ticket (`POST /api/v1/realtime/ticket` → 201, 32 random bytes, 60 s TTL in Redis, burned by `GETDEL` on first use — R14); rooms `org:<tenantId>`, `user:<userId>`, `member:<tenantId>:<memberId>`, `staff:<tenantId>` (joined only when `isStaff(permissions)`), `request:<id>` (only if authorized); events: `request.created|updated`, `workorder.assigned|status_changed`, `comment.created` (audience-filtered so internal notes never reach residents/vendors — edge Q78), `notification.created`, `sla.breached`; forced disconnect on deactivation and room leave on member removal via `evictUser()` (edges Q8/Q28). Events carry ids only and are cache-invalidation hints, never state.
- **Tests:** a socket from tenant A never receives tenant B events; an internal note is not emitted to the resident room; a removed member is disconnected and stops receiving; an unknown or reused ticket is rejected with `UNAUTHORIZED`; `request.subscribe` answers `{ok:true}` for staff and `{ok:false,code:'NOT_FOUND'}` otherwise. Plus 8 shared audience-rule tests, 3 worker publisher tests, 10 web client tests (fresh ticket per attempt, timeout, status).
- **Verify:** `pnpm -C apps/api test realtime` → **5 passing** (real Postgres via Testcontainers + real sockets) + `tickets.test.ts` → **6 passing** (60 s boundary, concurrent single use, malformed claims, oversized id) · `pnpm -C apps/worker test realtime` → **3 passing** · `pnpm -C apps/web test socket` → **10 passing** · `pnpm generate:api` regenerates `openapi.json` + `generated/api.d.ts` with the ticket route · live: 22 checks against the dev API + worker + Redis adapter, including a cross-process `sla.breached` published by the worker's own emitter reaching a staff socket while the resident socket stays silent. The 2026-11-30 audit re-ran the live socket channels for tenant A/B and asserted that a public `comment.created` payload carries ids and visibility only, never the comment body.
- **As built (deviations from the plan):** the emitter is a port (`RealtimeEmitter` with noop/recording implementations) wired in the composition root, so services never import the socket server; the worker publishes through `@socket.io/redis-emitter` on its existing BullMQ connection (channel/parser compatibility proved live, not assumed); `member:`/`staff:` rooms replaced per-request rooms for everything except explicit `request.subscribe`, because per-tenant broadcast + server-side audience filtering is one query instead of N. **Not in this task:** notification UI and invalidation wiring — that is P8-T5, and `apps/web/src/lib/socket.ts` is written and tested but not yet mounted in the app shell.

### P8-T5 — Frontend integration of realtime + notifications

- **Files:** `apps/web/src/features/notifications/*`, `apps/web/src/hooks/{use-socket.ts,realtime-invalidation.ts}`
- **Deliverable:** notification bell with unread badge, list panel; on realtime event → targeted TanStack Query invalidation; on reconnect → invalidate affected queries and show a “new updates” badge (no replay — edge Q77); preferences page.
- **Tests:** an event invalidates the right query key; a notification event refreshes the inbox and the count; reconnect triggers invalidation and shows the badge; marking one row read decrements the badge; marking all read clears it; the preference matrix saves as a whole. The 2026-11-30 audit added the panel's newest-eight limit and 99+ cap, Escape/outside close, the full inbox and unread filter, and preference persistence across a remount.
- **Verify:** `pnpm -C apps/web test notifications` → **17 passing** (audit run). The live browser run moved the bell 1 → 2 on a real `notification.created`, 2 → 1 after opening one row, cleared it with mark-all, kept a saved preference after reload, and flipped AR/EN + RTL/LTR at 1280 px and 375 px without horizontal overflow.
- **As built:** the bell is a non-modal header disclosure (Escape and outside click close it) fed by `/me/notifications/unread-count`; the panel fetches the newest eight only while open; `/app/notifications` is the cursor-paginated full inbox with an unread filter and `/app/settings/notifications` is the preference matrix. `useSocket` owns one connection per tab through a reference-counted module store and exposes a `generation` counter that increments on **re**connection. `useRealtimeInvalidation` maps each event to narrow query-key prefixes (no broad refetch), drops events naming another tenant, and treats a positive `generation` as “everything realtime-backed is stale” (edge Q77). The socket factory is a test seam; `test/setup.ts` installs a disconnected stub so no suite opens a real connection. Count and list share the invalidation tree, so reading a row, reading all, or receiving `notification.created` all move the badge from the server’s answer rather than client arithmetic.
- **2026-11-30 audit (P7 → P8-T5):** 948 → 962 tests. The audit found one real defect: a post-commit Redis outage in the notification batcher turned a successful status change into a `500` and suppressed the realtime hint. The fix catches scheduling at both producer sites (`MaintenanceService` and `WorkOrderService`), reports it through `onBackgroundError`, and still publishes the notification; the in-app row remains committed. New coverage includes ticket TTL (including the 60 s boundary and concurrent consume), duplicate-event dedupe, the panel/page edge cases above, and a comment event assertion that no comment body travels on the socket. Live verification covered SLA response/pause/resume, worker escalation levels and idempotency, Arabic/English digest delivery through Mailpit, a replayed digest job producing no second mail, cross-tenant `404`s, and the browser flows listed under “Verify”. Known gaps are unchanged: `request_created`, `request_comment`, and `sla_breached` have no in-app producer, and derived request status changes do not notify.

### P8-T6 — Reminder and cleanup jobs

- **Files:** worker processors `reminders`, `cleanup`
- **Deliverable:** technician-no-response reminder/reassign (priority-based timeouts, edge Q48), stale in-progress reminder at 24 h (edge Q55), unconfirmed-resolution reminder day 3 + auto-close day 7 (edge Q46), orphan-upload cleanup, soft-deleted object retention purge at 30 days, org grace purge at 30 days.
- **Tests:** a fake clock drives each threshold and asserts exactly one action; auto-close writes a system activity event; cleanup never deletes an attached object.
- **Verify:** `pnpm -C apps/worker test reminders` → 4 passing.
- **Status:** ✅ done 2026-11-30 — the rules are pure functions in `@fixflow/shared` (`evaluateWorkOrderReminder`, `evaluateResolutionFollowUp`, `reminderDayKey`, `reminderBucketKey`), the SQL and the notification writes are in `@fixflow/db` (`findReminderTargets`, `applyWorkOrderReminder`, `applyResolutionFollowUp`, the three purge functions), and the worker owns discovery + the queue: a five-minute sweep enqueues one deterministic job per target per **hour** bucket (the job ledger's claim is permanent, so a daily id would let the first nudge suppress the escalation later that day), and the `reminders` processor re-reads the row and decides; the notification key keeps it to one message per stage per day. `pnpm -C apps/worker test reminders` → **4 passed**; cleanup **3**; sweep **4**; db integration **6**; contracts **6**; live: a real worker process found a fixture whose technician had not acknowledged for five hours, queued `remind-wo-…`, and wrote one `work_order_reminder` row (`stage: nudge`) to that technician with `emailed_at` null. Migration `0027` adds the two notification types. **Deviations:** (a) the no-response path nudges the assignee and escalates to holders of `request.assign` rather than auto-reassigning — nothing knows who is free, so a dispatcher decides; (b) `reminders` payload accepts `workOrderId` **or** `requestId`, because the resolution follow-up has no work order; (c) two notification types were added (`work_order_reminder`, `request_resolution_reminder`) instead of overloading `work_order_assigned`; (d) object-storage bytes are not deleted by the sweep — the row is the authorization record, and the bytes follow the driver's lifecycle rule.

### P8-T7 — Close the four notification producer gaps

- **Files:** `apps/api/src/modules/notifications/producer.ts`, `maintenance/{service,comments}.ts`, `work-orders/service.ts`, `packages/db/src/{sla-scan,notifications,recipients}.ts`, `apps/worker/src/main.ts`
- **Deliverable:** the producers the P8 audit listed as unwired — `request_created`, `request_comment`, `sla_breached`, and the request-status change derived from completing a work order — now write their in-app rows **inside the mutation's (or scan's) transaction**, deduped by the existing unique key, and publish the realtime hint plus schedule the batched email after commit.
  - `request_created` → the holders of `request.assign`, never the actor. A durable inbox row is not the ephemeral staff socket broadcast: every technician keeping every resident's leak is how a notification system gets muted.
  - `request_comment` → the other side: a staff reply tells the requester; a requester reply tells the dispatchers and the live assignees; an internal note tells staff only and never the resident (edge Q78).
  - `sla_breached` → dispatchers and live assignees, written by `scanTenant` in the same transaction as the escalation row, carried on the scan report so the worker publishes each bell hint and schedules the digest.
  - **Derived status** → `syncRequestStatus` now returns the requester's notification, and every caller (assign, auto-assign, work-order status) announces it after commit. Completing the last order resolves the request _and_ tells the person who filed it.
  - **Adjacent fix:** auto-assignment now notifies the picked technician exactly as manual assignment does; the derived-status work touched the same helper and leaving the assignee silent would have kept two assignment paths disagreeing.
- **Tests:** a resident's request raises one `request_created` for the dispatcher and none for the resident; a public staff reply reaches only the requester, an internal note only the other staff; a requester reply reaches the dispatchers; completing the last work order resolves the request and notifies the requester; an SLA breach writes one row per dispatcher per level, no duplicate on the next scan, and none for the resident; auto-assignment notifies the technician. Plus the digest id is shared by both processes (3 shared tests).
- **Verify:** `pnpm -C apps/api test notifications` → **31 passing** · `pnpm -C apps/api test escalation` → **11 passing** · `pnpm -C apps/api test work-orders` → **13 passing** · `pnpm -C packages/shared test notification` → **3 passing** · full repo **995 passed / 119 files**.
- **Status:** ✅ done 2026-11-30 — no schema change (the vocabulary already existed since P8-T3). Live: a real worker process escalated an overdue fixture (`breached: 1, escalated: 1`) and wrote one `sla_breached` row (`level: 1`, `reason: response_missed`, `emailed_at` null) for the dispatcher; the row is the durable half whose digest the worker queued. The three API-side producers are proved over the real HTTP stack in `notifications.integration.test.ts` (§16.3).

`pnpm -C apps/api test && pnpm -C apps/worker test`; manual: assign a work order with Mailpit open → email arrives in Arabic; open two browsers in different tenants → no cross-tenant events.

**Verified 2026-11-30:** `pnpm -C apps/api test` → **431 passed** · `pnpm -C apps/worker test` → **59 passed** · live: a bilingual digest reached Mailpit in both directions (AR `dir="rtl"`, EN `dir="ltr"`), a replayed digest job sent nothing, the socket channels stayed inside their tenant, and P8-T6's sweep wrote one reminder for a five-hour-unacknowledged order. See `project.md` §15.3.

---

# Phase 9 — Dashboard, Reports, Search

### P9-T1 — Dashboard metrics API

- **Files:** `apps/api/src/modules/reports/dashboard.ts`
- **Deliverable:** one endpoint returning open requests by status, overdue SLA count, critical open, unassigned work orders, per-technician active workload, 7/30-day resolution trend; single round-trip (parallel queries, no waterfalls), tenant-cached with TTL 60 s and invalidation on relevant writes (edge Q94/Q30).
- **Tests:** counts match seeded fixtures exactly; the cache invalidates after a status change; a request from another tenant never appears.
- **Verify:** `pnpm -C apps/api test dashboard` → 3 passing.
- **Status:** ✅ done 2026-11-30 — `GET /api/v1/organizations/:organizationId/dashboard` (behind `report.view`). The whole payload is **one SQL statement** (CTEs) inside `withTenant`, not a waterfall of queries: open-by-status, overdue, critical, unassigned, workload and trend are sub-selects of one row. **Overdue** counts an unanswered effective response target _or_ a passed effective resolution target, adding `paused_total_seconds` plus the running pause, so a clock that was on hold is not late (Q56). **Trend** reads `activity_events` (`to = 'resolved'`) rather than `resolved_at`, because closing clears that column and a trend built from it would drop every ticket closed after resolution; days are bucketed in the organization's timezone (R8) and the series is zero-filled to 30 points. **Cache:** `TenantCache` (Redis, key `cache:<tenant>:<resource>:<generation>`, TTL 60 s) with `INCR`-based invalidation on tenant, so a write is visible on the next read and a missed call site costs one window at most; Redis failure degrades to computing (Q79). Every request/work-order mutation that changes a number touches the cache (create, update when changed, status, cancel, reopen; order create, assign, unassign, auto-assign, status). `pnpm -C apps/api test dashboard` → **4 passing**; `pnpm -C apps/api test tenant-cache` → **6 passing**; OpenAPI registers the path under `Reports`; live: the aggregate ran against the development database for three tenants and returned sane counts, 30 trend points and 1 overdue clock each. **Deviations:** the 30-day series plus 7/30 totals is returned once (the UI reads the tail for 7 days); the overdue card counts response **or** resolution lateness while the dispatcher's queue lists resolution lateness — the card answers "broken promises", the queue answers "what to chase", and both are documented at their source.

### P9-T2 — Dashboard UI

- **Files:** `apps/web/src/features/dashboard/*`
- **Deliverable:** KPI cards (with real sparkline data, no fake numbers), status distribution chart, workload bars, overdue table, trend line (Recharts); skeleton, empty, and error states; `content-visibility` for long lists.
- **Tests:** KPI values render from the API; empty state when no data; chart accessible summary text.
- **Verify:** `pnpm -C apps/web test dashboard` → 3 passing.
- **Status:** ✅ done 2026-12-01 — the dashboard is a real screen, not a placeholder. **KPI cards** carry the six numbers the API sends (`openTotal`, `overdueSla`, `criticalOpen`, `unassignedWorkOrders`, `resolvedLast7Days`, `resolvedLast30Days`); nothing is invented and a zero renders as `0`, never a dash. The 7-day card's sparkline is the **tail of the 30-day series**, so it costs no extra request and describes the window beside it. **Status distribution** is a stacked bar plus a labelled row per status — the four tuple members from the contract, so a fifth status is a compile error — each with count and whole-percent share in text. **Workload** is a bar per technician scaled to the busiest, with the number printed and the bar `aria-hidden`. **Trend** is Recharts over the last seven days (the tail of the payload, the same window the card counts), wrapped in `dir="ltr"` because a time axis reads oldest-to-newest in both languages. **Overdue table** reuses the SLA queue's rows and hook, shows five and links to `/app/sla`; a role holding `report.view` without `request.view_all` gets the numbers above and an honest line in the card instead of a failed page. **Accessibility:** the chart is not readable, so every chart carries its own accessible equivalent — a sentence stating the total and a real `<table>` of the seven days — and the SVG is `aria-hidden` so nothing is announced twice. **States:** skeleton on the page's own grid (no layout jump), a dedicated 403 screen (a refusal is not a failure), a retry on error, and an empty line above the zeros. `content-visibility: auto` on table rows. **Realtime:** `['dashboard', organizationId]` was added to the invalidation map for `request.created`/`updated`, `workorder.*`, `sla.breached` and reconnect, so the cards catch up without waiting for the API's 60-second window. **`pnpm -C apps/web test dashboard` → 10 passing**; whole web suite **225 passing / 29 files**; repo-wide **1016 passing / 122 files**; typecheck ✓ ×7, lint ✓ ×7, build ✓, format ✓. **Live:** registered and verified a user through the real mail flow, created a tenant, a property → building → unit, a category and a request, then drove it pending → critical → in progress → resolved through the API; the browser rendered `openTotal 1 / critical 1 / pending 100%`, then `0 open / 1 resolved` with the trend line and its seven-row table once the resolution landed, in Arabic RTL. **Deviations:** the trend draws seven days rather than thirty (the 30-day series would put a mostly-empty month behind a seven-day headline, and the card beside it counts seven); the chart is skipped entirely when the month has no resolutions, because an all-zero axis is not a trend; `content-visibility` is applied to the short overdue table rather than a long list, since the dashboard has no long list to protect — the property is kept for when one arrives.

### P9-T3 — CSV export

- **Files:** `apps/api/src/modules/reports/export-csv.ts`, worker `exports`
- **Deliverable:** streaming CSV for requests/work orders with active filters, 100 000-row cap, formula-injection escaping (`= + - @` prefixed) at export time only (edge Q96), large exports go to a job and are emailed as a short-lived authorized link (edge Q95).
- **Tests:** a cell `=cmd` exports as `'=cmd`; stored data unchanged; over the cap returns `413 EXPORT_TOO_LARGE`; the link expires and requires authorization.
- **Verify:** `pnpm -C apps/api test export-csv` → 4 passing.
- **Status:** ✅ done 2026-12-01 — **exceeded the plan's verification: `pnpm -C apps/api test export-csv` → 10 passing**, not 4. **One CSV definition, three processes.** The pure format (`packages/shared/src/csv.ts`: RFC 4180 quoting, `

`, UTF-8 BOM, formula escaping) and the column layout (`export-layout.ts`) are shared, so the API's streamed file and the worker's stored file cannot disagree about a header or an escape. **Q96 proved at the boundary:** a title of `=HYPERLINK("http://evil.test","اضغط")` exports as `'=HYPERLINK(...)` while the stored row in PostgreSQL stays byte-for-byte what the resident typed — escaping is a property of the output, never of the data. **Q95 is now actually wired, and that took fixing two real bugs.** (1) `LocalStorageDriver.signedUrl` hard-coded `/api/v1/uploads/raw/`, so every export link pointed at the attachments route, which refuses an `exports/` key — the driver now picks the route from the key's namespace, and the in-memory driver mirrors it so tests assert the real URL. (2) `POST /exports/:resource/csv` built the file synchronously and answered `413` above the cap, so the worker processor had **no producer at all** and a resident with a six-figure queue would have occupied a request handler and then been refused. `store()` now counts first and, above the cap, enqueues an `exports` job and answers `202 {kind:'queued'}`; with no producer configured it answers `413` naming the limit rather than a `202` for a job that does not exist. **A leak closed before it shipped:** the worker read with `seesEverything: true`, on the theory that the API had already decided. That was right about the _decision_ and wrong about the _transport_ — the payload carried no decision, so a resident's queued export would have contained the whole tenant. The job now carries `scopeToMember` (the resolved answer, not the permission), the worker rebuilds the filters with `resolvedExportFilters`, and a test asserts a scoped job reaches the reader scoped. `countWorkOrderExport` replaced a hard-coded `0` that made the cap invisible on work orders. **A third bug found only by clicking:** `STORAGE_LOCAL_DIR=./uploads` resolved against each app's cwd, so the worker wrote `apps/worker/uploads` while the API read `apps/api/uploads` — the signature verified, the object did not exist, and the mailed link answered `403` with nothing naming the cause. `resolveStorageRoot()` walks up to `pnpm-workspace.yaml`, so `./uploads` names one directory for every process; an absolute path is still passed through untouched. **Live, end to end:** signed in through the real mail-verification flow, filed three Arabic requests plus one leading-formula title, downloaded `requests.csv` (BOM ✓, Arabic `برج النخيل / شقة ١٢` intact, `'=HYPERLINK` escaped), requested a stored export (`202`, key under `exports/<tenant>/`, URL on `/exports/raw/`), followed it with **no session** → `200 text/csv`, then `403` for a tampered signature and `403` for an extended expiry; enqueued a real `exports` job, saw the worker log `export written` with 4 rows, found the Arabic “ملف التصدير الذي طلبته جاهز” mail, followed its signed link → `200`, BOM ✓, 4 rows. **Gate:** `pnpm -C apps/api test export-csv` → 10/10; worker exports → 6/6; repo-wide **1053 passing / 126 files**; typecheck ✓ ×7, lint ✓ ×7, build ✓ ×7 (the barrel had to stop re-exporting the storage driver — it imports `node:fs`, which broke the browser build; Node-only callers use `@fixflow/shared/storage`), format ✓. **Deviations:** the plan said “streaming” — the inline path builds the file in memory and sends it, because `100 000` rows is the cap and a real stream would have to hold a transaction open for the whole download; the batches are keyset, which is what keeps it bounded. `assets` and `users` were dropped from the job's `resource` enum: neither had a producer or a column layout, so they could only ever dead-letter.

### P9-T4 — PDF export

- **Files:** `apps/api/src/modules/reports/export-pdf.ts`
- **Deliverable:** HTML→PDF via Puppeteer with correct Arabic shaping and RTL, request/work-order report layouts, memory-conscious browser reuse, concurrency cap (edge Q97).
- **Tests:** generated PDF has >0 pages and contains the request code in extracted text; AR layout uses `dir="rtl"`; concurrent requests are queued not OOM.
- **Verify:** `pnpm -C apps/api test export-pdf` → 3 passing (skip-if-no-browser in CI, run in the browser-enabled job).
- **Status:** ✅ done 2026-12-01 — `pnpm -C apps/api test export-pdf` → **7 passing**, not 3; with the two browser-free suites (`pdf-layout` 8, `pdf-browser` 8) and one new OpenAPI test, P9-T4 adds **24 tests**. **Three layers, one seam each.** `pdf-layout.ts` is the document as a **string** — direction, wording, escaping, the filter provenance line, the empty state — so `dir="rtl"` and "a resident's `<script>` never becomes markup" are assertions that need no browser and run in milliseconds. `lib/pdf-browser.ts` is the only thing that knows Chromium exists: lazily imported, launched on first render, reused, relaunched after a crash, pages capped by a FIFO `createLimiter`. `export-pdf.ts` reads through **the export queries** (`buildExportFilters`, `readRequestExportBatch`/`readWorkOrderExportBatch` with the cap as the batch limit, so `hasMore` _is_ the over-cap answer) — an export that reimplemented visibility is the one that leaks a queue. **Chromium vs the plan's "Puppeteer":** `puppeteer-core` against the machine's Chrome/Edge rather than the full package with its 180 MB download, `PDF_BROWSER_PATH` naming the binary in a container, and a platform search (Chrome then Edge on Windows, `/usr/bin/chromium*` on Linux) that a stale env var cannot disable. **Arabic shaping is proved, not assumed:** pdf.js returns Arabic in **presentation forms** (`ﺎ`, `ﻳ`) from Chromium's embedded subset font, and `hasShapedArabic()` asserts exactly that range — unshaped or fontless output extracts nothing there. **Three real bugs, all found by rendering a page and reading it rather than trusting a green suite.** (1) `displayHeaderFooter` is one switch, so asking for page numbers also stamped Chromium's **default header** (document title + a timestamp in the _browser's_ locale) above the report's own; the footer options now carry a blank `headerTemplate`. (2) The test seam for "this deployment has no browser" used `resolveExecutable?.() ?? search`, and `??` reads an injected `null` as "nothing configured" — so the browser-less test rendered a document with the machine's Chrome. It failed for the right reason and the fix is an explicit `undefined` check. (3) A `@page { size: A4 }` rule in the stylesheet overrode the landscape orientation the layout asked for, and a clipped glyph is still in the content stream — so no amount of extracted text could reveal it. Measuring the produced page did: `expect(size.width).toBeGreaterThan(size.height)` failed against `595 × 842`. The rule is gone and the geometry has one owner. **Caps:** 1 000 rows for a print (a 100 000-row PDF is a hundred thousand pages), `413 EXPORT_TOO_LARGE` naming the CSV route above it. **Live:** a real development stack (API on :4010, worker delivering mail) registered through Mailpit → tenant `النخيل لإدارة العقارات` → `برج النخيل` / `شقة ١٢` → Arabic request → `GET …/exports/requests.pdf` → `200 application/pdf`, **63 377 bytes, 1 page, A4 landscape (842 × 596 pt), shaped Arabic, `REQ-000001` present**; `?lang=en` answered `200 application/pdf`. **Deviations:** the driver sits in `apps/api/src/lib` rather than `packages/shared` (only the API renders a PDF today; P11's invoice reuses it and the move is mechanical), the PDF is the **filtered list report** the CSV already is rather than a per-request job sheet (P11 adds the per-entity document), and there is **no UI button** yet — the export surface is API-only, as P9-T3 left it.

### P9-T5 — Arabic-aware search

- **Files:** `packages/db/sql/search.sql` (extensions + normalized generated column + GIN), `apps/api/src/modules/maintenance/search.ts`
- **Deliverable:** `pg_trgm` + `unaccent`; a SQL `normalize_arabic()` (alef forms → ا, ى→ي, ة→ه, strip diacritics, Arabic-Indic digits → Latin); generated `search_text` column + trigram index; search across title/description/code/unit label; `EXPLAIN` shows the index in use.
- **Tests:** searching `احمد` finds `أحمد`; `مصطفي` finds `مصطفى`; `٢٠٢٤` finds `2024`; diacritics ignored; empty query returns the normal list.
- **Verify:** `pnpm -C apps/api test search` → 5 passing + `EXPLAIN (ANALYZE)` output pasted into `project.md`.
- **Status:** ✅ done 2026-12-01 — `pnpm -C apps/api test search` → **7 passing**, not 5. **One definition of the folding rules:** `packages/db/sql/search.sql` is bootstrap SQL (applied before Drizzle's journal, because a generated column cannot reference a function that does not exist yet) that creates `pg_trgm`, `unaccent`, and an `IMMUTABLE PARALLEL SAFE normalize_arabic()` folding hamza/alef forms → ا, ى → ي, ة → ه, Arabic-Indic digits → Latin, and deleting diacritics and tatweel. The stored side is a **generated `search_text` column** (`title || ' ' || description || ' ' || code`) with a **GIN `gin_trgm_ops` index** (migration **0028**); the typed side calls the _same SQL function_ on the term, so the two cannot drift. **The unit label is resolved first, not joined:** `findMatchingUnitIds` runs inside the same `withTenant()` transaction and the condition becomes `search_text ILIKE … OR unit_id IN (…)`; an empty match drops the `IN`, because an `OR` spanning two relations cannot use either index — measured at 150 000 requests, the `LEFT JOIN … OR` variant forced a parallel sequential scan of ~820 ms. **Blank means no filter:** the contract's `q` now allows an empty value so the search box can clear with `q=`, and the i18n placeholder names the unit. **Proof the index is used:** the seventh test seeds 20 000 requests with the tenant context set, runs `ANALYZE`, and asserts the plan contains `maintenance_requests_search_trgm_idx` and `Bitmap Index Scan`; the captured plan (1.931 ms planning, 0.228 ms execution, 1 row) is pasted in `project.md` §21.3. Repo-wide **1084 passed / 130 files**; typecheck ✓ ×7, lint ✓ ×7, build ✓ ×7, format ✓.

### Phase 9 — Exit verification

`pnpm -C apps/api test && pnpm -C apps/web test`; manual: dashboard numbers match the DB; export a CSV in Arabic and open it; export a PDF and confirm shaping.

**Verified 2026-12-01:** `pnpm test` (repo-wide) → **1084 passed / 130 files, exit 0**; `pnpm -r typecheck` ✓ ×7 · `pnpm -r lint` ✓ ×7 · `pnpm -r build` ✓ ×7 · `pnpm format:check` ✓. Dashboard (API 4 + UI 10), CSV (API 10 + worker 6), PDF (7 + layout 8 + driver 8), search (7). Manual evidence is recorded in `project.md`: dashboard rendered in the browser and matched the endpoint (§18.3), the Arabic CSV and PDF were downloaded and read (§19.5, §20.5), and search was exercised through HTTP with the trigram plan captured (§21.4).

---

# Phase 10 — Admin: RBAC UI, Org Settings, Vendors, Preventive Maintenance

### P10-T1 — Roles & permissions UI

- **Files:** `apps/web/src/features/settings/roles/*`, `apps/api/src/modules/roles/*`
- **Deliverable:** role list (system roles read-only with a Duplicate action — edge Q22), permission matrix editor with allow/deny per permission, guard preventing granting beyond the actor's own permissions (edge Q21), disabled roles shown as inert (edge Q18).
- **Tests:** duplicating a system role yields an editable custom role; a manager cannot grant `role.manage` if they lack it (403); editing a role takes effect on the member's next request; deny beats allow in the matrix.
- **Verify:** `pnpm -C apps/api test roles && pnpm -C apps/web test roles` → 5 passing.
- **Status:** ✅ done 2026-12-02 — `pnpm -C apps/api test roles` → **11 passing** and `pnpm -C apps/web test roles` → **6 passing** (the plan asked for 5 across both). **Four operations, one guard.** `GET …/roles` returns the roles _and_ the catalogue, and the three writes sit behind `role.manage` — the read included, because a permission matrix is the tenant's authority model, not a listing. **Nobody decides a capability they do not hold (Q21):** every grant in a write is checked against the actor's _effective_ set, `deny` as strictly as `allow` — taking a capability away from Finance is authority over it — and a refusal answers `403 PERMISSION_NOT_HELD` naming the keys in `details`. **A shipped role is read-only (Q22):** `PATCH` on one answers `409 SYSTEM_ROLE`; `POST …/roles/{roleId}/duplicate` copies its matrix into an editable tenant role (the name defaults to `<source> (copy)`, trimmed to the 60-char limit) and the copy then follows every rule a tenant role does. **`grants` replaces the matrix** — a merge could not express "this permission is gone" — the contract rejects a repeated key before the primary key can (`400 VALIDATION_ERROR`), and `z.enum(PERMISSIONS)` turns a typo into a 400 instead of a foreign-key failure. **`memberCount` rides on every role:** "disable this" is a decision about people, and the count is what the warning reads. **The UI's third position (`unset`) is the model, not a convenience:** a two-state switch would write a deny for every permission nobody touched. `apps/web/src/features/settings/roles/*` renders the list with built-in/custom/disabled badges, a dialog whose matrix is grouped by domain with one native `<select>` per permission, and Enable/Disable as a single click; `nav-items.ts` gains a `ShieldCheck` entry for `org_admin`, and `screens.test.ts` gains the `roles.` group. **Two existing guards were wrong, and fixing them was part of the task:** the catalogue-completeness check looked up `t('roles.memberCount', { count })` literally and reported a correct plural call as missing — it is plural-aware now (`hasKey`, six suffixes present in _both_ locales so the parity test still holds); the OpenAPI reverse-direction test enumerated operations by hand and so reported the four new paths as unimplemented — they are declared in their own table with a tag-and-security assertion. **The web build failed twice on this machine, not on this code:** `vite:esbuild-transpile remove …\Temp\esbuild-…: Access is denied` — the known antivirus lock on `%LOCALAPPDATA%\Temp`; with `TEMP`/`TMP` on `D:` the same build emitted `roles-page-*.js` in 13.3 s. Repo-wide **1102 passed / 132 files**; typecheck ✓ ×7, lint ✓ ×7, build ✓ ×7, format ✓; **no migration** — the RBAC tables have existed since P3-T2. Live: the whole flow was driven against the development stack (Postgres 17 + Redis in Docker, Mailpit for mail) — §22.5 in `project.md`.

### P10-T2 — Members and invitations

- **Files:** admin UI + API additions
- **Deliverable:** member list with roles and status, invite (7-day token, resend invalidates the previous — edge Q12, rejects an email that already belongs to another org — edge Q13), approve/reject join requests, suspend, remove (session kill + “former member” display).
- **Tests:** accepting an expired invite → 410; resend invalidates the first token; inviting a cross-org email → 409; removed member's sessions die immediately.
- **Verify:** `pnpm -C apps/api test invitations` → 4 passing.
- **Status:** ✅ done 2026-12-03 — `pnpm -C apps/api test invitations` → **15 passing** across two files (12 service + 3 routes, the plan asked for 4) and `pnpm -C apps/web test members` → **5 passing**. **An invitation is a table, not a pending membership:** `organization_members.user_id` is `NOT NULL`, so an address that has never signed up has no row to write; `invitations` carries the email, the role, a SHA-256 of the token, a seven-day expiry, and `accepted_at`/`revoked_at`, with a partial unique index keeping one live offer per address per tenant. **Accepting needs no session, so it needs its own policy:** migration **0029** adds the standard isolation policy plus a `FOR SELECT` policy keyed on `app.invitation_token`, written transaction-locally by `withInvitationToken()` — one row, exact hash match, no writes (the same shape as the `app.current_user` precedent). **Resend revokes and re-inserts** rather than overwriting, so the superseded link answers `410 TOKEN_USED` and the history survives (Q12); a cross-organization address is refused with `409 SINGLE_MEMBERSHIP` at invitation time _and_ again at acceptance, and an address already in this tenant with `409 EMAIL_TAKEN` (Q13/R1). **Acceptance has two paths:** an existing account is linked and keeps its password; a new address creates a user with `email_verified_at` set, because a link that reached the inbox is the proof `verify-email` would ask for. **The roster grew three operations:** `PUT …/members/{id}/roles` replaces the set and refuses any role carrying a permission the actor lacks (`403 PERMISSION_NOT_HELD`, Q21 applied to appointment), `suspend` ends access immediately while keeping the grants so `reactivate` restores the member, and `remove` drops them so reactivation answers `409` — all three share the extracted `assertNotLastAdmin` (Q14). **`GET …/roles/options` is the slim picker** the P10-T1 §22.6 follow-up asked for: four fields behind `member.manage`, mounted in the roles router, with the matrix read left at `role.manage`. **The live run found a real routing bug:** mounted inside the `/members` router the picker's path was `/organizations/{id}/members/roles/options`, so the UI's documented `/roles/options` answered `404`; the transcript in `project.md` §23.5 shows the fixed path and a full invite → resend → accept → suspend → reactivate flow over real HTTP and Mailpit. **Web:** `features/settings/members/*` (join requests, team, pending invitations, four dialogs) and a public `/accept-invitation` page with three states; `members.*` and `auth.invitation.*` copy in both locales, and `screens.test.ts` gained the `members.` prefix.

### P10-T3 — Organization settings

- **Files:** settings UI + API
- **Deliverable:** name, slug (change keeps a redirect from the old slug via `slug_history` — edge Q16), timezone, locale default, max open work orders per technician, auto-assign toggle, join-approval toggle, delete organization (30-day grace, access blocked immediately, purge job — edge Q17).
- **Tests:** slug change reserves the old slug and redirects; delete blocks login/API during grace; purge removes tenant data and objects.
- **Verify:** `pnpm -C apps/api test org-settings` → 3 passing.
- **Status:** ✅ done 2026-12-03 — `pnpm -C apps/api test org-settings` → **10 passing** (the plan asked for 3), `pnpm -C apps/web test organization-settings` → **5 passing**, `pnpm -C apps/worker test tenant-purge` → **4 passing**, `pnpm -C packages/shared test organization-settings` → **8 passing**. **Settings live in the jsonb column they were created for**, read through one typed reader (`readOrganizationSettings`) that validates key by key and substitutes the documented default, so a hand-written row cannot make auto-assignment compare against `NaN`; the screen writes back a _merge_, which is what lets the column keep a key this build does not know. `organization.manage` joins the catalogue as its own capability (migration **0030**), separate from `role.manage`: renaming or deleting the workspace is not the same authority as editing its role matrix, and the backfill grants it to every existing `org_admin` by turning `FORCE` off for two tenant tables **inside the migration transaction** and back on before it commits — a fresh tenant gets it from `SYSTEM_ROLES` at creation. **A slug is an address, not a label:** renaming inserts the old handle into `slug_history` (public, like the directory, because a stranger following a bookmark has no tenant) in the same transaction as the rename and the directory update, `GET /organizations/resolve/{slug}` answers `{ organization, redirected }` so a client can tell a redirect from a live handle, and `POST /organizations` now refuses a retired handle with `409 SLUG_TAKEN` — the `slug` primary key makes the reservation a database fact, and one advisory lock serialises the two-statement "not somebody else's former handle" check. **Deleting is two-phase:** `deleted_at` + `deleted_grace_until` end access at once — the directory entry is removed (so the tenant cannot be found or joined), every member's sessions are destroyed and their sockets evicted — while the rows wait thirty days; `loadContext` answers `410 ORGANIZATION_DELETED` for a member, `me()` reports nothing rather than a workspace that cannot open, and `resolveTenant` skips a dead tenant. **The purge was quietly broken for a non-superuser owner, and fixing it was part of the task:** `purgeOrganizations` now deletes **one tenant per transaction inside `withTenant`**, because a context-free `delete from organizations` is filtered by `FORCE ROW LEVEL SECURITY` — the local container's owner is a superuser (so the old code passed a test) and Neon's is not; the API suite proves the delete under `fixflow_app` itself. Objects go before rows: the worker reads a departing tenant's `storage_key`s through the runtime role, empties them, and only then removes the tenant, and a tenant whose storage could not be emptied is **postponed** a sweep rather than purged — the rows are the only index of where the bytes live, so that is the one mistake with no recovery. The join-approval toggle is enforced in `join()` (open enrolment grants the shipped `resident` role so the person arrives able to report), the tick timezone is validated with `Intl` (the same engine that computes the deadlines), and the screen itself replaces the **last placeholder in the product**: `/app/settings` is now a hub of four real destinations, `Placeholder` and the `placeholder.*` copy are gone, and `screens.test` asserts the settings groups instead.

### P10-T4 — Vendors and quotes

- **Files:** `packages/db/src/schema/vendors.ts`, `apps/api/src/modules/vendors/*`, UI
- **Deliverable:** vendor records + user link, assignment of work orders to vendors, quote flow `Draft → Submitted → Approved/Rejected` with `quote.approve`, vendor-facing projections that exclude internal notes **and resident contact details** (edge Q24 follow-up), vendor invoice requires `work_order_id` (edge Q90).
- **Tests:** vendor sees no internal notes and no resident phone/email; a technician cannot approve a quote; an invoice without a work order → 400.
- **Verify:** `pnpm -C apps/api test vendors` → 3 passing.
- **Status:** ✅ done 2026-12-03 — `pnpm -C apps/api test vendors` → **6 passing** (the plan asked for 3), `pnpm -C apps/web test vendors` → **5 passing**, `pnpm -C packages/db test vendors` → **5 passing**, `pnpm -C packages/shared test quote-status` → **5 passing**, `pnpm -C apps/api test openapi` → **36 passing** (96 documented paths, up from 85). Migrations **0031** (three tables, one partial unique index each: one live vendor per job, one live offer per firm per job), **0032** (RLS: `ENABLE` + `FORCE` + the standard isolation policy on all three) and **0033** (`vendor.manage` + `quote.approve` backfilled onto every existing `manager` role). **A vendor assignment is its own table, not a nullable `member_id`.** Making `work_order_assignments.member_id` nullable would have weakened every consumer of that table — reminders, exports, recipient selection — to express a party that is not a person; `work_order_vendor_assignments` states instead what the product means: a job is either done by a team of people or handed to one firm, and a partial unique index says so (`R23`). **A money document always names its job** (edge Q90): `createVendorQuoteRequestSchema` requires `workOrderId`, so the telephone quote and the portal quote take the same body and "which job is this for?" cannot be forgotten; the invoice half of Q90 remains P11's `invoices.work_order_id`, where that table is created (`R24`). **The firm's portal is a projection, not a permission** — `/vendors/me/**` carries no guard because being linked to a vendor record _is_ the authority, and the service resolves that link from the caller's membership; the payload carries the report's text, the property name, the unit label, the checklist, and the firm's own quotes, and carries no requester name, phone, email or internal note (asserted three ways: no key, no value, and a `404` on the comments endpoint). **Approval is not execution** (edge Q89): `quote.approve` is a separate capability, the shipped `manager` role now holds it with `vendor.manage`, the technician holding the job gets `403`, and a decision is final (`409 ILLEGAL_TRANSITION` on the second one). **Two defaults guard the workflow:** a second live quote for the same firm and job answers `409` (and the database's partial unique index says the same if the service is bypassed), and a retired vendor refuses new assignments while keeping every quote it ever submitted. One defect found while writing it: `sql` chunks interpolating `${vendors.tenantId}` inside a select-list subquery render the bare column, so the correlated subquery read `"tenant_id"` and Postgres answered _ambiguous_; the subqueries now name `"vendors"."tenant_id"` explicitly, and `openapi:write` caught a second one — `ErrorEnvelope` read at module scope, before the registry that imports this module had initialised.

### P10-T5 — Preventive maintenance

- **Files:** `packages/db/src/schema/preventive.ts`, worker `preventive`, UI
- **Deliverable:** schedules (property/unit/asset, category, `mode: fixed_interval|from_completion`, interval days, next_run_at, is_active); job generates at most the **last** missed cycle after downtime (edge Q86); an open previous work order raises a manager alert instead of duplicating (edge Q87).
- **Tests:** 5 missed cycles generate 1; an open previous order creates an alert and no new order; `from_completion` schedules from the actual completion date; deactivating stops generation.
- **Verify:** `pnpm -C apps/api test preventive` → 4 passing.
- **Status:** ✅ done 2026-12-03 — `pnpm -C apps/api test preventive` → **5 passing**, `pnpm -C packages/db test preventive` → **5 passing**, `pnpm -C packages/shared test preventive` → **7 passing**, `pnpm -C apps/worker test preventive` → **4 passing**, `pnpm -C apps/web test preventive` → **4 passing**, `pnpm -C apps/api test openapi` → **37 passing** (98 documented paths). Migrations **0034** (`preventive_schedules` + `preventive_runs`, one unique index on `(tenant, schedule, cycle_due_at)`) and **0035** (RLS on both, `preventive.manage` added to the catalogue and backfilled onto `org_admin` **and** `manager`, and the `notifications.type` CHECK widened for `preventive_blocked`). **Q86 is the interval arithmetic, not a loop that stops.** `nextSlotAfter` returns the first slot _strictly after now_, so five missed weekly cycles generate one request and move the schedule to next week — and the unique index on the cycle makes a second generation impossible even if two workers race. **Q87 is a notification, not a skip.** A previous job still open blocks generation, keeps `next_run_at` where it is (the schedule keeps asking) and tells everyone with `request.view_all` once per cycle — the notification key is `(type, schedule, cycle)`, so a five-minute sweep does not become a five-minute alarm. **`from_completion` waits for reality**: after generating, `next_run_at` becomes `null`, and the scan resumes from `coalesce(resolved_at, closed_at) + interval`, so a job that ran three weeks long pushes the next one out instead of stacking on it (`R25`). **A preventive request is scheduled work, not a promise**: it is filed as `source = 'staff'` by the schedule's author with the category's suggested priority, and deliberately gets **no SLA clock** — the escalation engine exists for reports from people, and starting a clock there would have the worker chasing its own plan (`R26`). Concurrency: `for update skip locked` on the schedule row, so a second worker skips rather than waits, and the cycle's unique index is the second gate. **A defect the live run exposed:** the first `from_completion` implementation set `next_run_at` to `null` at creation, which meant such a schedule could never fire its first job; creation now sets it to `startsAt` (or now), and `null` means only "waiting for the generated job to finish". Live: a schedule five weekly slots overdue became exactly one `REQ-000002`, `next_run_at` moved to the next future slot, and the worker logged `{"tenants":32,"due":1,"generated":1,"blocked":0,"resumed":0,"msg":"preventive sweep"}` (§26.5).

### Phase 10 — Exit verification

`pnpm -r test`; manual: create a custom role with a deny, assign it, confirm access changes on the next request; invite a technician and complete an invite flow end to end.

---

# Phase 11 — Billing (EGP, no gateway)

**Objective:** internal invoicing on top of completed work, with an explicit state machine. No Stripe.

### P11-T1 — Invoice schema and state machine

- **Files:** `packages/db/src/schema/billing.ts`, `packages/shared/src/invoice-status.ts`
- **Deliverable:** `invoices` (tenant_id, invoice_number unique per tenant, work_order_id required, currency default `'EGP'`, subtotal/tax/total `numeric(12,2)`, status `draft|issued|partially_paid|paid|void`, issued_at, due_at), `invoice_lines`, `payments` (amount, method `cash|bank_transfer|cheque`, reference, received_at); documented transitions; amounts computed in integer minor units to avoid float error.
- **Tests:** totals match line sums including tax rounding; `void` from `paid` rejected; partial payment yields `partially_paid`; currency defaults to EGP.
- **Verify:** `pnpm -C packages/shared test invoice-status && pnpm -C packages/db test invoices` → 5 passing.
- **Status:** ✅ done 2026-12-03 — `pnpm -C packages/shared test invoice-status` → **6 passing**, `pnpm -C packages/db test invoices` → **7 passing** (the plan asked for 5 across both). **The tables are `invoices` (number unique per tenant, `work_order_id` `NOT NULL` for Q90, `currency default 'EGP'`, `numeric(12,2)` totals, `tax_rate_basis_points`, `draft|issued|partially_paid|paid|void`, issue/due/void timestamps and reason), `invoice_lines`, and `payments` (`cash|bank_transfer|cheque`).** Composite FKs tie every row to its tenant and its work order/invoice; CHECKs enforce `total = subtotal + tax`, the tax-rate arithmetic, the state/timestamp pair, a non-empty void reason, EGP-only currency, positive payments, and non-negative lines. **Money is an integer end to end:** `packages/shared/src/invoice-status.ts` parses decimal strings to piasters, sums them, and applies basis-point tax with `BigInt` half-up rounding, so a third decimal or a float never reaches the column. **The lifecycle is one table** (`draft → issued → partially_paid → paid | void`; `paid → void` refused; `void` needs a reason), and `invoiceStatusForPayments` derives `partially_paid`/`paid` from the balance. Migrations **0036** (three tables) and **0037** (standard `ENABLE`+`FORCE` isolation policy on each) were applied to the development database; the catalogue-driven RLS coverage test passes. **Deliberately P11-T2:** the API, UI, PDF, timeline events, the invoice-number allocator, and the decision whether `manager` receives `invoice.manage` (today only `org_admin` holds it). Full evidence in `project.md` §27.

### P11-T2 — Invoice API and UI

- **Files:** `modules/billing/*`, `apps/web/src/features/billing/*`
- **Deliverable:** create from a completed work order (prefilled lines from work logs/vendor quote), issue, record payment, void with reason, list with filters; invoice PDF (reuses P9-T4) with Arabic support; timeline events for every transition.
- **Tests:** issuing twice → 409; recording a payment larger than the balance → 400; PDF contains the invoice number and the EGP total; a resident cannot read invoices (permission).
- **Safeguards:** the A–H checklist below is binding. It records delivered A–F, the remaining verification gaps, and unimplemented G–H; it does not change the historical status line.
- **Verify:** `pnpm -C apps/api test billing` → 4 passing.
- **Status:** ✅ done 2026-12-03 — `pnpm -C apps/api test billing` → **7 passing** (the plan asked for 4), plus **2** web tests, **7 more** database guard tests (14 total in `invoices.integration.test.ts`), and **1** shared overpayment test. **The API** creates a draft from a completed work order (prefilled from the approved quote, then work logs, then the title), edits drafts only, issues, lists/filters, records payments, voids with a reason, and serves the PDF. **The four instruction-file rules are enforced twice, once in the service and once where the row lives:** (1) an overpayment is `400 PAYMENT_EXCEEDS_BALANCE`, and the `payments` trigger locks the invoice and refuses a sum above the total; a payment on a draft/void is refused; (2) each payment records `recorded_by_member_id` from the session, `method`, `reference`, `received_at`, and `created_at` (the screen shows both times); a direct receipt delete is refused; (3) after issue the financial fields, lines, and issue snapshot are frozen by the service and by triggers — the only correction path is `void` with a reason plus a replacement, and `paid → void` is refused; (4) issue renders the PDF once, stores the bytes, and pins `key`/`sha256`/size/created-at; download verifies and serves those bytes and never re-renders, and a missing/altered snapshot is `409 INVOICE_PDF_MISSING`. **Also:** one live invoice per work order (partial unique index; void frees the job), `INV-000001` allocated atomically per tenant, timeline events are `internal` so the resident who cannot read invoices cannot read their amounts, `manager` receives `invoice.manage` (migration 0039 + `MANAGER_GRANTS`), migrations **0038–0040** applied, OpenAPI now **104 paths**, and `/app/invoices` + `/app/invoices/:id` cover list, create, edit draft, issue, pay, void, and download. Live proof: real PDF **70,791 bytes**, SHA-256 `d43e52c2…54a58`, byte-identical after payments; overpayment `121.07` refused against balance `121.06`; paid void `409 ILLEGAL_TRANSITION`. Full evidence in `project.md` §28.

#### Billing integrity safeguards — normative checklist (added 2026-12-04)

> **Documentation-pass conflict:** `تعليمات.txt` describes this work as "before P11-T2", but P11-T2 was delivered on 2026-12-03 (`9614fb4`; `project.md` §28). This checklist does not reopen that delivery and does **not** mark any new item complete. It records which safeguards A–F are already enforced, which verification is still missing, and specifies G–H (payment failure/refund lifecycle and provider webhooks), which are **not implemented** and must not be claimed.

**Implementation order (binding):** schema/constraints → shared domain rules → service/route → PDF/storage issuance → UI → optional provider integration. No API or UI for a rule may land before the rule and its database guard exist. Concurrency and crash tests belong in `P12-T2` if P11-T2 is not reopened.

1. **A. Overpayment protection.**
   - **Implement:** compute `outstanding = invoice.total − Σ(committed payments)` in integer piasters inside the write transaction; reject `amount > outstanding`, zero, and negative amounts; accept exact settlement; refuse payments on draft/void invoices; return `400 PAYMENT_EXCEEDS_BALANCE` with the remaining balance. The client never supplies the balance or total.
   - **Enforce:** shared `assertPaymentWithinBalance`; service lock/sum; `payments_amount_range` CHECK (`amount > 0`); `payments_billing_guard` trigger re-sums under the invoice row lock.
   - **Required tests:** exact balance accepted; one piaster over → `400`; zero → `400 VALIDATION_ERROR`; negative → `400`; draft/void → `409`; direct SQL overpayment → `23514`.
   - **Current state:** ✅ delivered. The four pre-existing cases remain; the zero path is fixed at the contract (`positiveMoneyAmountSchema`) so `0`, `0.00`, `00.00`, and negatives answer `400 VALIDATION_ERROR` with a field path, and the HTTP test in `billing.integration.test.ts` proves no receipt is written and the balance is untouched. The shared `RangeError` remains as the last domain guard.

2. **B. Concurrent payment protection.**
   - **Implement:** lock the invoice with `SELECT … FOR UPDATE`, recalculate the outstanding balance from committed receipts inside the transaction, insert the payment, and update the derived invoice status atomically. Document the `READ COMMITTED` assumption; do not rely on a preliminary check or frontend validation. The trigger is a second line of defence, not a substitute for the lock.
   - **Required tests:** two concurrent payments where only one fits → one `201`, one `400`, and the receipt sum never exceeds the total; two concurrent split payments → both `201`; a forced deadlock/serialization failure leaves no payment and maps to a stable retryable error.
   - **Current state:** ✅ delivered. The invoice lock and database trigger remain the two layers. Two integration tests now force the simultaneous case: two `60.00` payments against a `100.00` invoice produce one `201` and one `400 PAYMENT_EXCEEDS_BALANCE` with one receipt; two concurrent `50.00` split payments both commit and settle the invoice. `isRetryableTransactionError` maps PostgreSQL `40001`/`40P01` to `409 CONFLICT` with `Retry-After: 1` (unit-tested through both codes on a wrapped cause chain), so an aborted race is not reported as a server fault.

3. **C. Payment audit metadata.**
   - **Implement:** every successful receipt stores amount, currency (inherited from the immutable EGP invoice), method, optional provider/bank/cheque reference, invoice ID, recording member ID from the session, server-generated `created_at`, and the asserted `received_at`. Client-supplied actor, tenant, and server timestamps are rejected. Receipts are append-only: no update route, no delete route, and a database delete guard.
   - **Required tests:** actor equals the session membership, not a body field; cross-tenant member/invoice rejected; missing recorder rejected; direct delete rejected; `received_at` is distinct from `created_at`; strict schemas reject `tenantId`/`recordedByMemberId`/`createdAt`.
   - **Current state:** Pre-existing in P11-T2 and tested for receipts. Failed attempts and refunds are specified in G but not implemented.

4. **D. Issued invoice immutability.**
   - **Implement:** keep `PATCH` draft-only; freeze the invoice number, work-order reference, creator, currency, subtotal, tax, total, tax rate, and PDF snapshot after issue; freeze line inserts/updates/deletes; allow correction only through `void` with a reason plus a replacement; refuse `paid → void`; keep one live invoice per work order and free the job on void.
   - **Required tests:** `PATCH` after issue → `409 INVOICE_ALREADY_ISSUED`; direct SQL update of each frozen field → `23514`; line insert/update/delete after issue → `23514`; paid void → `409 ILLEGAL_TRANSITION`; replacement only after void; number unchanged.
   - **Current state:** Pre-existing in P11-T2 and tested.

5. **E. Immutable PDF snapshot.**
   - **Implement:** render once at issue from an explicit issue snapshot whose status is `issued` (the current code renders while the row is still `draft`, so the badge says Draft); store the bytes in private object storage; persist object key, SHA-256 hash, byte size, and creation time; make download verify hash/size and serve the stored bytes; never re-render an issued invoice; return `409 INVOICE_PDF_MISSING` if the snapshot is missing or altered; include the fields listed in `edgeCases.md` Q109.
   - **Required tests:** issue twice → `409` and one stored document; download before/after payments/void is byte-identical; hash and size mismatch → `409`; missing object → `409`; Arabic/EGP content present; **the PDF says Issued/صادرة and not Draft/مسودة**; draft preview is allowed and not stored as the issue document.
   - **Current state:** ✅ delivered. The service renders an explicit `issueSnapshot` (`status: 'issued'`, `issuedAt`, `dueAt`) inside the lock, not the draft row, so the badge and dates describe the document being issued; a missing due date prints "Not set" rather than "Not issued yet". The billing integration test asserts the Arabic document contains `صادرة` and neither `مسودة` nor `لم تُصدر بعد`. The R2 production driver is P13 work and is not built yet.

6. **F. Recoverable invoice issuance.**
   - **Implement:** mark `issued` only after render and upload succeed and the database update commits; on update failure roll back and best-effort delete the uploaded object; use a deterministic tenant-scoped key so retry overwrites an orphan; make duplicate/concurrent issue idempotent (`409`); allocate numbers atomically at draft creation, never at issue; add orphan reconciliation and an explicit retry policy.
   - **Required tests:** render failure → draft with no PDF; upload failure → draft; database update failure → draft and object deleted; retry after any failure succeeds; crash between upload and update is detected/reconciled without an issued row; two concurrent issues → one `200`, one `409`; invoice number never duplicates or regresses.
   - **Current state:** ✅ delivered. The safe state transition, deterministic key, cleanup-on-update-failure, and atomic number allocation exist. Tests force render failure, upload failure, and a database update failure (a temporary trigger), each leaving a `draft` with no key and no stored object, and each succeeding on retry; two concurrent issue attempts produce one `200` and one `409`. **Orphan reconciliation landed in P12-T2:** the worker's cleanup sweep now reads a tenant's draft invoices with no snapshot, computes the deterministic key, and deletes the object only when it exists (`findOrphanInvoiceCandidates`; worker test + database test).

7. **G. Payment failure and refund lifecycle.**
   - **Implement (not now):** if a provider integration is scoped, add payment states `pending → succeeded | failed` and successful-capture refund states `succeeded → partially_refunded | refunded`. Pending and failed never reduce the invoice balance; only successful captures count; failed attempts are retained as provider events/audit records, not successful receipts. Refunds are append-only rows bounded by `captured − prior refunds`, recording amount, currency, actor, server time, provider reference, and reason. Never use negative payments or edit/delete a receipt. Keep the existing invoice state machine unchanged; invoice-level correction remains a credit note or `void` + replacement. Do not add a `refunded` invoice state implicitly.
   - **Required tests:** pending/failed do not change the balance; successful capture does; partial refund reduces only the refundable remainder; over-refund → stable `400 REFUND_EXCEEDS_CAPTURED`; refund on failed/pending → `409`; duplicate refund event is idempotent; refund actor/time are server-session values; original receipt remains byte-for-byte unchanged.
   - **Current state:** Not implemented. P11-T2 records manual captures and deliberately has no refund or payment-status surface.

8. **H. Provider webhook idempotency (optional integration).**
   - **Implement (not now):** verify the provider signature over the raw body before parsing; store each event once under a unique `(provider, provider_event_id)`; insert the processed event and apply the business change in one database transaction; duplicate events return `200` with no second effect; retries return `5xx` until processing can commit; stale/out-of-order events are no-ops, and a refund before success is deferred/reconciled rather than applied blindly; resolve tenant, invoice, and payment from a server-side provider-object mapping, never from webhook-supplied tenant IDs or metadata; dead-letter poison events with a Sentry alert.
   - **Required tests:** forged signature writes nothing; duplicate event yields one payment; two concurrent deliveries yield one effect; refund before success does not apply out of order; processing failure rolls back event and business change and the retry succeeds; unknown mapping writes nothing; cross-tenant resolution is impossible; authenticated unknown event types are recorded and ignored.
   - **Current state:** Not implemented. Stripe and all provider dependencies remain optional/later; P11-T2 must not add them.

**Status rule:** the historical `Status` line under P11-T2 is the record of the 2026-12-03 delivery. Nothing in this checklist may be reported as delivered without fresh test output; G–H and every partial gap above are follow-up work.

**Follow-up delivered 2026-12-04 (fresh output):** `pnpm -C apps/api test billing` → **14 passing** (was 7): zero/negative validation, two-payment race, split-payment race, concurrent issue, render failure, upload failure, database-update failure, and the Q109 issued-status assertion. `pnpm -C apps/api test error-handler` → **13 passing** (was 12) including `40P01`/`40001` → `409 CONFLICT` with `Retry-After`. The repo-wide coverage gate (`pnpm test:coverage`) exited 0. **G–H remain unimplemented by design (D4/no gateway); F's orphan reconciliation landed in P12-T2.**

---

# Phase 12 — Testing & Quality Gates

### P12-T1 — Domain unit coverage to 80%

- **Files:** `packages/shared/src/**/*.test.ts`, coverage config
- **Deliverable:** coverage thresholds per package (80% statements/branches on `packages/shared` + domain services); `pnpm test:coverage` in CI.
- **Verify:** `pnpm test:coverage` → report shows ≥80% on the targeted packages.
- **Status:** ✅ done 2026-12-04 — `pnpm test:coverage` → **exit 0** across six packages: **1250 tests / 154 files** (shared 174/19, contracts 6/1, db 196/22, api 551/62, web 250/35, worker 73/15). `@vitest/coverage-v8` is installed in every workspace package; `packages/shared` and `apps/api` carry an 80% floor for statements, branches, functions, and lines. **Measured:** shared **91.70% lines / 95.56% branches / 94.34% functions**; API **90.63% lines / 80.76% branches / 93.96% functions**. The shared gain came from new tests for `notifications.ts` (vocabulary, dedupe-key slugging/bounds), `export-layout.ts` (BOM, column order, quoting, English→Arabic category fallback), and the in-memory storage driver. CI's unit step now runs `pnpm test:coverage`, and the root script is sequential so the database suites do not starve the jsdom suite.

### P12-T2 — Integration suite hardening

- **Files:** `apps/api/test/integration/*`
- **Deliverable:** every route module gets at least one happy path + one authorization-denied case; the RLS suite runs on every CI run; composite-FK and pooled-context tests included.
- **Verify:** `pnpm -C apps/api test:integration` → all green, with a printed count of tests per module.
- **Status:** ✅ done 2026-12-04 — `pnpm -C apps/api test:integration:report` → **exit 0, 332 tests across 20 areas**: assets 8, attachments 6, auth 70, billing 14, categories 6, invitations 15, maintenance 32, memberships 22, middleware 6, notifications 21, organizations 10, preventive 5, properties 14, realtime 5, reports 21, roles 11, sla 33, route matrix 18, vendors 6, work-orders 9. **The route matrix is new** (`test/integration/route-authorization.integration.test.ts`, 18 tests): it mounts every module and asserts a representative guarded operation answers `401` with no session and `403 FORBIDDEN` for an active member whose roles were removed — the case a happy-path suite cannot see. Auth and notifications are asserted as self-service (session required, no permission) and the organization directory as public. `scripts/integration-report.ts` is the reusable per-module count, wired as `test:integration:report`. **Full gate:** `pnpm test:coverage` → **exit 0, 1271 tests / 155 files** (api 569/63, db 197/22, worker 75/15). **RLS/composite-FK/pooled context:** the quality job's `pnpm test:coverage` runs `packages/db` on every CI run — `tenant-rls.integration.test.ts` (12 tests, including "no tenant table without an isolating policy" and pooled-connection non-leak) and `tenant.integration.test.ts` (9 tests, including "does not leak tenant context across pooled connections"); composite-FK refusal is proved in `invoices.integration.test.ts` ("refuses another tenant's work order") among the schema suites. **Also closed here:** F's orphan-PDF reconciliation — `findOrphanInvoiceCandidates` (db, 1 new test) feeds the worker cleanup sweep (2 new tests), which deletes a deterministic draft key only when the object exists.

### P12-T3 — Frontend component and a11y baseline tests

- **Files:** `apps/web/**/*.test.tsx`
- **Deliverable:** forms (validation + error states), RTL/LTR rendering, theme behavior, loading/empty/error states, keyboard focus on dialogs; `prefers-reduced-motion` respected.
- **Verify:** `pnpm -C apps/web test` → green with a listed count.
- **Status:** ✅ done 2026-12-04 — `pnpm -C apps/web test` → **40 files, 269 passing** (was 35/250: **+5 files, +19 tests**). **Forms:** `features/auth/form-a11y.test.tsx` drives the _real_ registration form — an empty submit moves focus to the first invalid control, marks all three `aria-invalid`, renders each message with `role="alert"` and wires it through `aria-describedby`, and sends **no request**; fixing one field clears only that error; a server refusal appears as the translated key with the typed values intact. **Dialogs:** `components/ui/dialog-focus.test.tsx` proves focus enters the dialog on open, Tab stays inside across two full wraps, **Shift+Tab wraps from the first control to the last**, the background is `aria-hidden` while open, and closing from the close button returns focus to the opener. **Loading/error:** `components/layout/state-surfaces.test.tsx` pins `LoadingScreen` as a `role="status"`/`aria-live="polite"` region with a decorative spinner, and `RouteError` as the 404 copy for a router 404, the failure copy (never the stack) for a crash, with retry and a `/` link. **Theme:** `components/layout/theme-toggle.test.tsx` cycles light → dark → system, paints `.dark` + `color-scheme`, persists the _preference_, and speaks Arabic. **Reduced motion:** `styles/reduced-motion.test.ts` reads the shipped stylesheet — the media query must cover `*`/`::before`/`::after`, both `animation-duration` and `transition-duration` with `!important`, `animation-iteration-count: 1`, and `scroll-behavior: auto`, and `main.tsx` must import it. **RTL/LTR was already covered and is not duplicated:** `app-shell.test.tsx` (4: logical utility classes in both directions, every Arabic nav label), `dialog.test.tsx` (2: only logical positioning, `rtl:` translate), `i18n/index.test.ts` (10: `dir`/`lang` per language, title/meta), `landing-page.test.tsx` (11: Arabic render, direction-aware chevron). Empty states remain asserted per feature (properties, assets, vendors, preventive, notifications, dashboard, SLA) — seven screens, no shared component to invent.

### P12-T4 — Playwright end-to-end

- **Files:** `e2e/{auth,request-lifecycle,tenant-isolation,technician,admin}.spec.ts`, `playwright.config.ts`
- **Deliverable:** the 7 journeys from the floor plan: login · create request · manager assigns · technician starts and logs · resolve · requester sees the timeline · cross-tenant access denied. Runs against a seeded compose stack; uses `with_server.py`-style readiness waiting (webapp-testing skill) for local runs.
- **Verify:** `pnpm e2e` → 7 passing, headless, with a trace on failure.
- **Status:** ✅ done 2026-12-05 — `pnpm e2e` → **9 passing** (the 7 journeys: login, create request, dispatcher assigns, technician starts/logs, resolve, requester timeline, cross-tenant refused), headless Chromium, trace retained on failure. `playwright.config.ts` + `e2e/{auth,request-lifecycle,tenant-isolation}.spec.ts` + `e2e/support/{demo,sessions}.ts` + `e2e/global-setup.ts`; `@playwright/test ^1.65.2` at the root. **Ruling:** the plan’s five spec files became three — the lifecycle journeys are steps of one request, and cross-file state would need a side channel while the extra two files would duplicate setup. **Known gap:** there is no dispatch UI in the product, so “manager assigns” drives the real endpoints with a real administrator session and the technician/requester meet the result in the browser (§36). Sessions are saved once per role (`e2e/.auth`, git-ignored) so re-runs do not exhaust the ten-per-quarter-hour login limiter; the sign-out journey signs in fresh because signing out revokes the session.

### P12-T5 — CI quality gates

- **Files:** `.github/workflows/ci.yml`
- **Deliverable:** format check → lint → typecheck → unit → integration (Postgres+Redis services) → build → E2E smoke (chromium) → coverage upload; `knip` job for unused exports/deps; required checks documented.
- **Verify:** a PR with a deliberate lint error fails; a clean push passes all jobs (paste the run URLs into `project.md`).
- **Status:** ✅ done 2026-12-05 — hosted run [47525377385](https://github.com/AmjadIbrahim1/fixflow/actions/runs/47525377385) is **green on all five jobs**, after two CI-only failures were found and fixed (`project.md` §42) — `.github/workflows/ci.yml` now carries **five jobs**: **quality** (`pnpm format:check` → `pnpm -r lint` → `pnpm -r typecheck` → `pnpm generate:api` → `pnpm test:coverage` → `coverage` artifact), **integration** (Postgres + Redis services, `pnpm db:migrate`, `pnpm -C apps/api test:integration:report`), **build** (`pnpm -r build`), **knip** (`pnpm knip --no-progress`), and **e2e** (seeded Chromium: migrate + seed, start API/worker/web, wait for `/health/ready`, `pnpm e2e`, traces and logs on failure). The `E2E_ENABLED` guard is removed. **The review caught a step that could never have passed:** the old integration job ran `psql -f packages/db/sql/000_roles.sql`, a file deleted when roles moved into `database-roles.ts`; the job now relies on the migration runner and `APP_ROLE_PASSWORD`. **`knip@6.51.1` is installed and green without loopholes:** 13 unused dependency entries removed, the drizzle schema aggregator declared an entry, six script-parsing false positives fixed in the root `db:*` scripts, 47 unused exports and 30 unused exported types made private or deleted (then `tsc` found the local-only leftovers), and two duplicate exports resolved. The only suppression is the documented reminder-constants barrel re-export. Required checks, local equivalents, artifacts, and the E2E setup are in `docs/ci.md`, linked from the README. **Evidence:** `pnpm knip` exit 0; `pnpm test:coverage` exit 0 with **165 files / 1319 tests** (shared 91.57% lines / 95.56% branches, API 90.70% lines / 80.91% branches); typecheck ✓ ×7; lint ✓ ×7; build ✓ ×7; format ✓; `pnpm e2e` **9/9 / 16.4 s**; frozen-lockfile install ✓; YAML parses the five jobs; a deliberate lint error exits 1. **Hosted history:** the first push (`92950de`) created [47512941419](https://github.com/AmjadIbrahim1/fixflow/actions/runs/47512941419), which never started because the account was billing-locked. After the lock cleared, [47522407200](https://github.com/AmjadIbrahim1/fixflow/actions/runs/47522407200) ran and exposed **two genuine CI-only failures**: (1) the storage-root containment test passed on Windows but `..\escape` resolved inside the root on Linux (`path.resolve` separator semantics) — fixed in `8414dc4`; (2) `apps/api/openapi.json` is git-ignored but the document suite reads it, so a clean checkout failed five tests — the quality job now runs `pnpm generate:api` (`df682b6`). **[Run 47525377385](https://github.com/AmjadIbrahim1/fixflow/actions/runs/47525377385) is green on all five jobs** (quality 6m24s, integration 3m06s, build 40s, knip 27s, E2E 1m14s). P12-T5 is ✅; branch protection still needs the five job names marked as required checks.

---

# Phase 13 — DevOps & Production Demo

### P13-T1 — Production Dockerfiles

- **Files:** `infrastructure/docker/{api,worker,web}.Dockerfile`
- **Deliverable:** multi-stage, pnpm-deploy pruned runtime, non-root user, `tini`/signal handling, healthcheck for api, no secrets baked in, images < ~250 MB for api/worker.
- **Verify:** `docker build` all three; `docker run` api against compose services → `/health/ready` 200.
- **Status:** ✅ done 2026-12-05 — `infrastructure/docker/{api,worker,web}.Dockerfile` + `nginx.conf.template` + `web-entrypoint.sh` + `.dockerignore` + `docs/deployment/docker.md`. All three build multi-stage on a **pruned `pnpm deploy --prod`** runtime (no `src`/`test`/`coverage`; API `/app` is 2.9 MB `dist` + 106 MB production `node_modules`), run **non-root** (`node` uid 1000; `nginx` uid 101 on port 8080), with **`tini`** as PID 1 for both Node services and **no secrets baked** (runtime env only; `.env*` excluded from the context). The API image carries an actual **`HEALTHCHECK`** on `/health/ready` and installs **Chromium + Noto Arabic fonts**, because PDF reports and invoices are real browser renders; it also ships `db/{dist,drizzle,sql}` so migrations are a release command. The web image proxies `/api` and `/socket.io` same-origin and resolves the API **per request** (Docker DNS), so it boots before the API and follows a restarted container. **Measured (pulled / on disk):** api **366.3 MiB / 1.51 GB**, worker **101.0 MiB / 496 MB**, web **30.4 MiB / 118 MB** — worker/web meet the ~250 MB pulled budget; api cannot, because the required Chromium/font set is ~200 MiB compressed (documented trade-off in §§41.6 and `docs/deployment/docker.md`). **Live proof:** `docker build` ✓ ×3; API against the compose Postgres/Redis → `/health/ready` **200** `{database:ok, redis:ok}` and `HEALTHCHECK healthy`; demo login **200**, `me` **200**, Arabic PDF **200** (2 pages, 109,802 B, 236 Arabic chars extracted with `pdfjs-dist`); worker consumed real `cleanup/email/notifications/reminders/exports` jobs and exited **0** in 0.6 s on SIGTERM; API exited **0** in 0.9 s; web `/` + SPA fallback 200, asset `immutable`, `/api` → API **401 JSON**, and with the API down `/` still 200 while `/api` answers **502**; migration release command exit 0 inside the image. **The build found three production-only bugs:** the API imported `drizzle-orm`/`openapi3-ts` as devDependencies (container died `ERR_MODULE_NOT_FOUND`; moved to `dependencies`), `@fixflow/db` did not ship `sql/` (bootstrap migrations missing; added), and nginx crashed at boot when the API was absent (resolver fix). Local gates: **1319 tests / 165 files**, typecheck ×7, lint ×7, build ×7, format, knip all green; **`pnpm e2e` 9/9 / 30.1 s**. P12-T5's hosted run is now **green** ([run 47525377385](https://github.com/AmjadIbrahim1/fixflow/actions/runs/47525377385), §42 in `project.md`); P13-T1 was started earlier on the owner's explicit instruction and was recorded as done on its own scope, while the gate has since been cleared independently.

### P13-T2 — Compose production profile

- **Files:** `infrastructure/compose/docker-compose.prod.yml`
- **Deliverable:** api + worker + web + postgres + redis with restart policies, env from file, volume for uploads in local driver, log driver settings.
- **Verify:** the prod profile boots and serves the app on one host.
- **Status:** ✅ done 2026-12-05 — `infrastructure/compose/docker-compose.prod.yml` (project `fixflow-prod`) runs **all five services** from the P13-T1 images: `postgres:17-alpine`, `redis:7-alpine`, `api`, `worker`, `web`, with `restart: unless-stopped` and a `stop_grace_period` that matches each process (API 15 s, worker 40 s, web 10 s, DB 30 s, Redis 15 s). **Only web:8080 is published**; API:4000, Postgres:5432, and Redis:6379 stay on the compose network, and `/api` + `/socket.io` reach the API through nginx so the session cookie remains same-origin. Configuration comes from one **env file** (`infrastructure/compose/production.env.example` → `.env.production`, git-ignored; secrets only there, and the web service deliberately gets no `env_file`). The API and worker share the named **`fixflow-prod-uploads`** volume at `/app/uploads`; Postgres and Redis have their own named data volumes. Every service logs with `json-file`, `max-size=10m`, `max-file=3`. Startup is health-gated (API/worker wait for healthy Postgres+Redis; web waits for a healthy API). Migrations run as a release command (`node node_modules/@fixflow/db/dist/migrate.js` in the API image), not at boot; the demo seed is blocked in production unless `SEED_ALLOW_PRODUCTION=true`. **Verified live on one host:** `docker compose config --quiet` exit 0 with all five services; all five healthy; migrations exit 0 (roles → bootstrap SQL → Drizzle → roles re-applied); seed opt-in created the demo tenant; `GET /` → **200**; `POST /api/v1/auth/login` and `GET /api/v1/auth/me` through :8080 → **200**; a PDF through web→api→Chromium → **200** (75,329 B, 134 Arabic chars); worker consumed its queues; **restart policy proved** by SIGTERM to the API's tini → graceful shutdown → Docker restarted it (`RestartCount=1`) and login was 200 again, while the web shell stayed 200 and `/api` answered 502 during the gap. Convenience scripts: `pnpm docker:prod:{config,up,down,logs}`; full commands and evidence in `docs/deployment/docker.md`. **Hosted CI:** [run 47538979551](https://github.com/AmjadIbrahim1/fixflow/actions/runs/47538979551) is green on all five jobs; the first run of this commit exposed a testcontainers teardown race, fixed in `6a4e156`.

### P13-T3 — CI image publish

- **Files:** `.github/workflows/release.yml`
- **Deliverable:** on tag: build and push `api`, `worker`, `web` to GHCR with semver + sha tags and buildx cache.
- **Verify:** a test tag publishes three images pullable from GHCR.
- **Status:** ✅ done 2026-12-05 — `.github/workflows/release.yml` runs on `v*.*.*` tags and publishes **`ghcr.io/<owner>/fixflow-{api,worker,web}`** with the full semver, `major.minor` (stable tags only; a pre-release gets full version + sha), and `sha-<short>` tags. It uses `GITHUB_TOKEN` with `packages: write`, lowercases the owner (GHCR rejects uppercase), and stores BuildKit cache in the Actions cache scoped per image (`type=gha`), so a warm matrix finishes in ~2.5 min. **The job pulls each published tag back from GHCR** and prints its image id/size — the pullability proof. **Verified with two tags:** pre-release `v0.1.0-p13t3.1` ([run 47542587434](https://github.com/AmjadIbrahim1/fixflow/actions/runs/47542587434)) and stable `v0.1.0` ([run 47543836737](https://github.com/AmjadIbrahim1/fixflow/actions/runs/47543836737)); all three publish jobs green, all nine tag references (`0.1.0`, `0.1`, `sha-ea697c9` × api/worker/web) resolve with `docker manifest inspect`, and **anonymous local `docker pull` succeeded for all three** (api 384,121,686 B, worker 105,934,673 B, web 31,912,727 B). CI on the same commit was green ([47542578420](https://github.com/AmjadIbrahim1/fixflow/actions/runs/47542578420)). Commands and the tag scheme are in `docs/deployment/docker.md`; the full record is §44 in `project.md`.

### P13-T4 — Deployment configuration

- **Files:** `render.yaml` (api + worker), `vercel.json` (web + `/api` rewrite), `docs/deployment/production-demo.md`
- **Deliverable:** Neon Postgres (with `fixflow_app` role created by a documented script), Upstash Redis, R2 bucket + CORS, Resend domain, Sentry projects; migrations run as a release command, never at boot; documented env matrix per environment.
- **Verify:** follow the doc from scratch on a clean account (or a dry-run checklist) with every command's expected output recorded.
- **Status:** ✅ done 2026-12-05 — `render.yaml` (API web service from `ghcr.io/amjadibrahim1/fixflow-api:0.2.0` with `healthCheckPath: /health/ready` and migrations in `preDeployCommand`; worker from the same tag; every secret `sync: false`), `vercel.json` (Vite build + same-origin `/api` and `/socket.io` rewrites), and `docs/deployment/production-demo.md` (Neon, Upstash, R2 + CORS, Resend, Sentry projects, Render, Vercel, env matrix, expected outputs). **Two prerequisites were implemented because the stack is not deployable without them:** (1) `R2StorageDriver` — S3-compatible put/get/exists/delete, async SigV4 presigned URLs, content types, and a `createStorageDriver` factory shared by API and worker; `STORAGE_DRIVER=r2` is now accepted only with all four R2 values. (2) `fixflow_discovery` — `LOGIN BYPASSRLS` with `SELECT` on exactly `organizations`, `work_orders`, `work_order_assignments`, `maintenance_requests`, `sla_instances` (no `users`/`auth_tokens`, no writes); the worker uses `DATABASE_URL_DISCOVERY` for discovery and the owner connection only for purge. **Verified:** R2 driver against a real S3 server (S3Mock) — put/get/presign/delete and a presigned GET 200 with the same body; discovery-role suite **22 passed**; shared **178 tests**; full local **1327 tests / 165 files**; `render.yaml` validated against Render's JSON schema; release **v0.2.0** ([run 47553247711](https://github.com/AmjadIbrahim1/fixflow/actions/runs/47553247711)) green ×3 with `0.2.0`/`0.2`/`sha-49b04ae` tags resolving and pulling; the GHCR API answers `/health/ready` 200 and the worker starts; CI [47553242562](https://github.com/AmjadIbrahim1/fixflow/actions/runs/47553242562) green. **Dry run:** no Neon/Upstash/Cloudflare/Resend/Render/Vercel billing account was available here, so the provider-side path is the recorded checklist with every expected output (the plan allows this); the parts that could be executed were. **Still open (not this task):** Sentry SDK wiring (P13-T5), Vercel realtime is polling-only, sandbox mode (P13-T6), and the one-org seed.

### P13-T5 — Sentry and observability

- **Files:** `apps/api/src/lib/sentry.ts`, worker init
- **Deliverable:** Sentry for api + worker + web with release tagging, request ids as tags, PII scrubbing (no emails/passwords/tokens/attachment URLs), alerts for error rate and queue backlog.
- **Verify:** a thrown test error appears in Sentry with the request id and no PII.
- **Status:** ✅ done 2026-12-05 — `packages/shared/src/observability.ts` (one scrubber: `scrubCredentials`, `scrubText`, and the `scrubSentryEvent` every app installs as `beforeSend`), `apps/api/src/lib/sentry.ts`, `apps/worker/src/reporter.ts`, `apps/web/src/lib/sentry.ts`, plus `apps/api/src/lib/queue-depth.ts` and `GET /health/queues`. Release tags (`RELEASE_VERSION` added to the API schema, `SENTRY_ENVIRONMENT` to the worker, `VITE_RELEASE_VERSION` on the web) and request-id tags on every report; `dataCollection` disables user info, cookies, headers, bodies, query parameters, GraphQL data, bound SQL parameters, queue job arguments, stack-frame variables, and source context lines, and the scrubber removes e-mail addresses, credentials, signed URL query strings, user objects, and person-named keys. The API reports only genuine `5xx`; the worker also reports scan, sweep, and rejection failures; the web app reports render crashes and `5xx` responses with the API's own `request_id`. Backlog alerts: `GET /health/queues` answers `503` above `QUEUE_BACKLOG_ALERT_THRESHOLD` (default 500) or when a queue cannot be read; the error-rate and backlog rules and thresholds are in `docs/observability.md` §4. **Verified:** **63 new tests** across five files (shared 19, api sentry 7, api queue-depth 8, web 9, worker 6, plus 4 error-handler and 4 health-route cases), each proving the event through a **recording transport** — the envelope Sentry would receive, with `request_id` present and e-mail/password/signed-query absent; full suite **170 files / 1390 tests**; typecheck/lint/build ✓ ×7; knip ✓; a live built API answers `/health/ready` **200** and `/health/queues` **200** with real Redis counts (dead letter 1 waiting, notifications 1 failed) and logs `errorReporting: logs-only, release live-0.3.0`. **Not available here:** the Sentry projects and their alert rules (no account), tracing (sample 0), and session replay (PII review). §46 in `project.md`.

### P13-T6 — Demo seed and sandbox mode

- **Files:** `packages/db/src/seed/{demo.ts,sandbox.ts}`
- **Deliverable:** multi-organization demo data (2 orgs, properties, units, residents, technicians, requests across every status, SLA states, invoices) with fictional names/emails; **sandbox mode** flag: per-visitor temporary tenant that auto-expires (edge Q99), outbound email disabled, per-tenant quotas, rate limits, Sentry-tagged demo events (edge Q100); documented test credentials.
- **Tests:** the seed is idempotent; sandbox tenants expire and are purged; demo mode never sends real email (driver stub asserts).
- **Verify:** `pnpm db:seed` twice → same row counts; a sandbox login works and its tenant disappears after expiry.
- **Status:** ✅ done 2026-12-05 — **both halves.** `packages/db/src/seed/second-organization.ts` adds «حدائق المعادي» (`maadi-gardens`) with an admin, a resident, a unit and one pending request under its own counter, so the isolation claim is demonstrable; `packages/db/src/seed/sandbox.ts` creates a per-visitor tenant (roles, admin membership bound to a unit, categories, SLA policy) with a one-time random password for a `@sandbox.demo` address; the six-hour expiry and the request quota live in `organizations.settings.sandbox`, which the discovery role may read, so the worker sweep purges expired sandboxes with the same objects-then-rows rule as the grace purge (`label` added to distinguish the two log lines). **Abuse controls (edge Q100):** `POST /api/v1/demo/sandbox` exists only with `DEMO_MODE=true` (else `404`), is limited to 3 per address per hour, answers `Cache-Control: no-store`, and returns credentials for the normal login endpoint instead of a session; each tenant gets `SANDBOX_REQUEST_QUOTA` (default 25) requests enforced inside the create transaction with a new `429 DEMO_QUOTA_EXCEEDED`; API error events carry `demo: true`; the worker's no-op mail driver was extracted to `apps/worker/src/mail/suppressed.ts` so "never sends" is a test rather than a closure. **Verified:** **19 new tests** (db seed **14**, api demo **9**, worker suppressed **2**, tenant-purge +1) and full suite **174 files / 1409 tests**; `pnpm db:seed` twice on the development database → identical counts with two organizations and 6 requests; a live built API answered **201** + `no-store` for a sandbox, **200** for its login and `org_admin` membership, and **404** for the route with the flag off. `docs/demo.md` documents both organizations' credentials and the sandbox contract; `project.md` §47.

### P13-T7 — Documentation set

- **Files:** `README.md`, `docs/{architecture,api,database,deployment,decisions,ar}/**`
- **Deliverable:** README (what/why, stack, screenshots, live demo + credentials, local run in 5 commands, test commands, limitations stated honestly); ADRs 0001–0006 (modular monolith, PostgreSQL + Drizzle, multi-tenant shared schema, RLS and tenant context, sessions over JWT, REST + OpenAPI); ERD (Mermaid); tenant-isolation explainer; API conventions; Arabic quick-start in `docs/ar/`.
- **Verify:** a fresh clone → README steps → app runs, exactly as written (perform it literally).
- **Status:** ✅ done 2026-12-05 — README rewritten against what exists (dashboard, exports, PDF, admin, billing, preventive, vendors, realtime, observability, sandbox) with **six screenshots** from the seeded tenant and an explicit "not built" list (no public demo URL, no gateway, no audit log, no calendar, no custom domain, no multi-org switch); `docs/decisions/` **0001–0006**, `docs/database/erd.md` (three Mermaid diagrams), `docs/architecture/tenancy.md`, `docs/api/conventions.md`, `docs/ar/quick-start.md`. **Verify performed literally** from a `git clone` into a clean directory: `pnpm install` → `pnpm db:migrate` (roles, bootstrap SQL, migrations, roles re-applied) → `pnpm db:seed` (2 organizations, 10 accounts) → `pnpm dev` → `/health/ready` **200**, web **200**, `POST /api/v1/auth/login` **200** through the Vite proxy, `memberships/me` **200** `org_admin @ nile-facilities`. **It found two shipped defects** — `db:seed` failed on an unbuilt `@fixflow/shared`, and `pnpm dev` raced the dependency builds; both fixed by a `build:deps` chain (shared → contracts → db) run first by `dev`, `db:migrate`, `db:seed` (`f0f994f`). `project.md` §48.

### P13-T8 — Architecture map

- **Files:** `fixflow/floorplan/` (generated)
- **Deliverable:** run the vendored floorplan skill (`node superpowers`-independent; use `floorplan/skills/floorplan/scripts/{scan,describe,build,open}.mjs`) to produce the interactive map for the repo; link it from the README as a portfolio artifact.
- **Verify:** `index.html` opens and covers >90% of code files; no unassigned directories left.
- **Status:** ✅ done 2026-12-05 — `scan.mjs` → `build.mjs` → `describe.mjs` → `build.mjs` over one repo (599 code + 29 config files, 2139 import edges, 151 routes); `floorplan/architecture.json` written by hand: **56 nodes** with plain-English summaries, 7 external services (PostgreSQL, Redis, Resend/SMTP, object storage, Sentry, Chromium), 11 edges static analysis cannot see (queues, the discovery reads, the same-origin `/api` proxy), 3 flows (a resident raises a request, a technician closes the job, an SLA breach escalates), a 6-stop tour, 6 annotations on the invariant-bearing files. **Verified:** `build.mjs` exit 0 after fixing a directory-as-tour-target, config-kind paths (CI/deploy manifests), host matchers that matched nothing, and three unassigned files → **628/628 files mapped, 0 unassigned (plan asked >90%)**; `index.html` is a 2,903,115-byte self-contained page ending `</html>`; `status.mjs` reports 628 files / 44 nodes; `pnpm knip` and `pnpm format:check` green with the generated folder excluded. Descriptions: 14 hand-written for the plumbing + 302 generated from the symbol table (316/628); route descriptions remain the scanner auto names and `floorplan/descriptions/` is the refinement path. Committed (with only `.cache` ignored) so a clone can open the README link. `project.md` §49. **Re-run and completed 2026-12-06 (`project.md` §50):** the skill is now actually **vendored in the repository** at `.agents/skills/floorplan/` (54 files, upstream 0.11.0 `haydenschmitty/floorplan`) — the earlier claim of a vendored skill was only true of the workspace copy outside the repo — with `.prettierignore` and `knip.json` excluding it so the gates stay green, and `.agents/**` added to `architecture.json`'s `ignore` so the tool is not mapped as app code. `refresh.mjs` found 53 changed files, then two `describe.mjs` rounds through 16 parallel subagents produced **hand-written names and one-sentence descriptions for 628/628 files, 151/151 routes and 43/43 modules, 0 unassigned** (the 316 mechanical "Exports A, B, C." entries are gone); `recent-work.json` highlights this session; `floorplan/serve.mjs` serves the map at `http://127.0.0.1:4378` and `serve.mjs --export` writes a portable `floorplan/fixflow-map.html`.

### P13-T9 — Architecture diagnosis (Archify)

- **Files:** `.agents/skills/archify/` (vendored), `.archify/analysis.config.json`, `.archify/<run>/analysis/repo.analysis.html` (generated)
- **Deliverable:** install the `archify` skill in the repository and run its Code Analysis over the working tree to produce a source-backed diagnosis — the module dependency Atlas, detected cycles, configured layer checks and complexity hotspots — linked from the README.
- **Verify:** `archify doctor` reports ready from the vendored copy; `code-analysis prepare` exits 0 with `status: ok` and no parse errors; the report HTML opens and the live workbench URL answers 200; the generated report stays out of git while its config is tracked.
- **Status:** ✅ done 2026-12-06 — upstream 3.3.4, vendored at `.agents/skills/archify/` (605 files, 22.9 MB, text only — the bundled TypeScript parser is 9.7 MB of it). The first `prepare` failed with `extract/tsconfig-invalid` on `.tmp/deploy-api-test/tsconfig.json` (scratch from an earlier fresh-clone check whose `@fixflow/config` path does not resolve there); the fix was a real analysis config — `.archify/analysis.config.json` copies the default `exclude` list verbatim (arrays replace the defaults, so a partial list would have analysed `node_modules`) and appends `.tmp`, `.dev-logs`, `.agents`, `floorplan` and the report folder. Result: **361 files analysed, 192 excluded by role (tests/generated), 0 parse errors, 1 011 external imports resolved, 277 unknown; 43 findings — 4 errors, 6 warnings, 33 info.** The errors are structural and were left alone deliberately: an **18-file import cycle** between `apps/api/src/openapi/paths/*` and `registry.ts`; package-level cycles `apps/web/src/components ⇄ features` (95 files), `apps/worker/src ⇄ processors`, `packages/shared/src ⇄ email`. Warnings: `createApiRouter` cyclomatic **65** (296 lines), `MembersPage` 30 (418), `RequestDetailPage` 29 (254), `WorkOrderDetailPage` 28 (324), `RequestForm` 26 (261), plus one deferred/type-only lib⇄modules component. **Verified:** `doctor` ready (exit 0) from the vendored copy; report `repo.analysis.html` 3,987,258 bytes containing the Atlas and the findings, ending `</html>`; `archify start` serves `http://127.0.0.1:50675` → **200**; `pnpm format:check` and `pnpm knip` green with `.agents/skills/` and `.archify/` excluded; README gained an "Architecture diagnosis" section with the findings and the two regeneration commands. `project.md` §51.

### P13-T10 — Purged-tenant job safety

- **Files:** `packages/db/src/jobs.ts`, `apps/worker/src/processor.ts`, and their tests
- **Deliverable:** a queued job whose tenant has been purged must finish as an idempotent skip, not fail a foreign key, retry, and dead-letter — without hiding real database faults and without weakening the retry/dead-letter rules for every other queue.
- **Verify:** regression tests for the skip, redelivery, concurrency and the untouched global-email path; a real-Postgres test that the presence check is stable against a concurrent purge; a live worker run that logs `outcome=orphaned` and leaves the dead-letter count alone.
- **Status:** ✅ done 2026-12-06 — `tenantPresentForWork(tx, tenantId)` (`select id from organizations … for key share`) answers before the claim; the key-share lock is what closes the check-then-insert race, and it was proved by making a concurrent `delete` hit a 400 ms `lock_timeout`. `runJob` returns the new terminal outcome **`orphaned`** (one log line, no claim, no report, no dead letter); a failure of the check itself is still thrown and reported. **5 unit tests + 4 integration tests.** Verified live: a `cleanup` job for a non-existent tenant logged `job skipped: its tenant no longer exists` → `outcome=orphaned`, a job for the live demo tenant logged `outcome=done`, and the dead-letter queue did not move. `project.md` §52.1.

### P13-T11 — Closing audit (security findings, gates, readiness)

- **Files:** `project.md`, `Plan.md`, `docs/planning/*` (no application code)
- **Deliverable:** adjudicate the nine Health findings from the architecture map with evidence rather than assertions; run every repository gate; state the production-readiness position honestly, including what could not be tested.
- **Verify:** every one of the 133 API operations probed without a session; RBAC and tenancy probed with three real accounts; RLS probed in SQL as the runtime role; the seven gates run to completion.
- **Status:** ✅ done 2026-12-06 — **112 × 401**, 16 × 400 only for malformed bodies (401 with a valid one), 1 × 404, 4 legitimate successes (`/health/live`, `/health/ready`, `/echo`, `logout` 204); resident/technician get **403** on admin surfaces and **404** for another tenant; `fixflow_app` is `NOSUPERUSER NOBYPASSRLS` and a tenant transaction sees 5 of 48 requests; a foreign `Origin` gets **403 `CSRF_ORIGIN_REJECTED`**; the dev password is refused when `NODE_ENV=production`. Gates: `pnpm test` **1 418 tests / 174 files**, `pnpm e2e` **9 passed**, typecheck ×7, lint ×7, build ×7 (after redirecting `TEMP` — an esbuild temp-file `Access is denied` on this machine, not a code fault), `knip`, `format:check`. **Verdict: not production-ready** — no deployment performed, no backup/restore story, `register`/`resend-verification`/`change-email` unthrottled, `/echo` public, and no external credential (Neon, Upstash, R2, Resend, Sentry) available to test. `project.md` §52.

### P13-T12 — Inbox-free demo registration, and a mail driver that is not a demo decision

- **Files:** `apps/api/src/modules/{auth/service.ts,demo/routes.ts}`, `apps/api/src/server.ts`, `packages/contracts/src/auth.ts`, `apps/web/src/features/auth/{register-page,login-page,auth-api,use-session}.tsx|ts`, `apps/web/src/lib/{api-errors.ts,api-errors.test.ts}`, `apps/web/src/i18n/locales/{ar,en}.json`, `apps/worker/src/main.ts`, `apps/worker/src/mail/suppressed.ts`, `infrastructure/compose/docker-compose.yml`, `.env.example`
- **Deliverable:** a visitor must be able to create an account and sign in on a demo deployment that has no deliverable mailbox, and the register screen must say so before they type; outbound mail must follow an explicit setting rather than the demo flag; and the CSRF origin refusal must name the setting to fix instead of reporting a generic failure.
- **Verify:** registering on demo mode creates a verified account with no token and no job and the account can sign in immediately; a non-demo service still requires verification; the same flow works from the LAN origin the dev server prints; a test pins the new error-code mapping; `MAIL_DRIVER=none` never calls a transport.
- **Status:** ✅ done 2026-12-06 — the reported "تعذّر تنفيذ الطلب" was reproduced as `403 CSRF_ORIGIN_REJECTED` from the LAN origin and fixed on both layers (the code→copy map gained `originRejected`, and `.env` gained the origin). `DEMO_MODE=true` now creates the account verified, queues nothing and answers `requiresEmailVerification:false` (contract widened from `z.literal(true)` to `z.boolean()`); `GET /api/v1/demo/status` — mounted only with the demo — drives the note and the redirect in the UI. `MAIL_DRIVER` gained `none` and demo mode stopped deciding the transport; Mailpit left the dev compose and the docs. **Tests: +11** (3 api demo-mode integration, 4 web demo journey, 4 error-mapping). Live in Chromium from `192.168.1.62:5173`: note → register **201** → banner → login **200** → `/join`. `project.md` §53.

### P13-T13 — SEO audit (Claude SEO)

- **Files:** `docs/seo/fixflow-audit/**` (report, plan, envelope, fix kit, raw evidence)
- **Deliverable:** run the `claude-seo` plugin against the project's only public surface and produce a scored, evidence-backed report plus a sequenced action plan, without pretending that unmeasured things were measured.
- **Verify:** `validate_audit_data.py` passes; every finding cites an observation; the fix kit is generated but not applied; the report states what could not be measured.
- **Status:** ✅ done 2026-12-06 — cloned `AgriciDaniel/claude-seo`; its crawler refuses a loopback host by design, so the audit used the plugin's own `page_checks.py` on the raw response and the Chromium-rendered DOM, Lighthouse 12 against the production build, and HTTP probes of `/robots.txt`, `/sitemap.xml`, `/manifest.webmanifest`, `/favicon.ico`. **Health score 45/100** (`validate_audit_data.py` → 7 checks, 0 errors, 0 warnings): Technical 35, Content 45, On-Page 70, Schema 0, AI readiness 25, Images 70, Performance 68. The headline defects: robots.txt and sitemap.xml both answer 200 with the SPA shell, the raw HTML has no `h1`/copy/links, nothing carries canonical/OG/JSON-LD, and LCP measured 5.4 s with 870 KiB of JS. No Search Console, CrUX, backlink or keyword data was available and none was invented. `project.md` §53.4.

### P13-T14 — Architecture stabilization

> The owner asked for this as "P13-T10 — Architecture Stabilization"; T10 in this plan is the
> purged-tenant job fix, so this task takes the next number and records the alias here.


- **Files:** `lint-staged.config.mjs`, `apps/api/src/openapi/{registry-core.ts,registry.ts,paths/*}`, `apps/api/src/routes/api.ts`, `apps/api/src/lib/require-session.ts`, `apps/web/src/session/**`, `apps/web/src/components/layout/app-shell.tsx`, `.archify/analysis.config.json`, `package.json`
- **Deliverable:** make the maintenance findings actionable without changing behaviour — a commit hook that survives a many-file commit on Windows, the real import cycles removed, the intended ones identified as such, the router's complexity reduced where it is duplication, and the duplicate-code and boundary checks actually running.
- **Verify:** every change passes typecheck, lint, build and the full suite; the served OpenAPI document is byte-identical; the architecture map is rebuilt with 0 unassigned files; the boundary rules run clean; and no cycle is "fixed" merely because a report lists it.
- **Status:** ✅ done 2026-12-06 (`project.md` §54) — **the hook**: paths are split by a 3,000-character budget into several commands (a 1,245-file simulation went from a 65,088-character command to bounded ones; a real 80-file `lint-staged` run executed as two batches), `.prettierignore` is applied inside the task, and `js`/`mjs` joined the formatter. **The 18-file API cycle**: the registry instance and error envelope moved to `registry-core.ts`; the aggregated document is byte-identical (SHA-256 `4BB50062…1148F`), so the 152 routes and their schemas did not move. **The 95-file web cycle**: session state moved to `src/session/` (33 importers) and the notification bell became a slot the router fills — `components → features` edges went 9 → 0. **The two remaining package-level cycles are kept and documented**: a file-level Tarjan over 1,952 resolved edges found 0 cycles; they are parent-wires-child plus child-uses-sibling-leaf. **`createApiRouter` 65 → 54** by hoisting the tenant pair (an intermediate helper reached 29 but hid the mount literals from the map, which then lost the prefix on 102 routes — reverted). **Web pages reviewed, not split**, with the reason recorded. **Checks enabled**: 13 layers / 6 boundary rules (first run found a real `lib → modules` type inversion, fixed with a generic; now 0 violations) and `pnpm duplicates` (jscpd 5.4.3, **3.12%** against a 5% gate; the archify `duplicates` block is configured but disabled because `spawnSync` cannot launch the Windows shim). **Gates:** 175 files / 1 429 tests, 9 e2e passed, typecheck ×7, lint ×7, build ×7, `knip`, `format:check`, `duplicates`. **Map:** 630 files / 152 routes / 43 modules, 0 unassigned, all described.

### P13-T15 — SEO remediation

- **Files:** `apps/web/seo/{plugin.ts,prerender.mjs}`, `apps/web/{vite.config.ts,tsconfig.json,eslint.config.mjs,package.json}`, `apps/web/src/{main.tsx,lib/sentry-env.ts,lib/crash-reporter.ts,lib/sentry.ts,app/router.tsx,features/landing/landing-page.tsx,components/layout/route-error.tsx}`, `apps/web/test/seo.test.ts`, `.env.example`, `docs/seo/fixflow-audit/*`
- **Deliverable:** implement the nine findings from the audit on the production build — real `robots.txt`/`sitemap.xml`, crawlable HTML for the public page, canonical/Open Graph/Twitter/JSON-LD, and a critical path that does not ship the whole app to the landing page — without inventing a domain and without touching auth, permissions or tenant data.
- **Verify:** the production build serves the two files with the right content types, the raw HTML carries an `h1` and copy before JavaScript, the metadata validates, Lighthouse re-runs, and every project gate plus e2e stays green.
- **Status:** ✅ done 2026-12-06 (`project.md` §55) — the origin is `SEO_SITE_URL` with **no default**: without it the build warns, keeps the crawl rules, omits the canonical and emits no sitemap. `/robots.txt` → **200 `text/plain` 526 B**, `/sitemap.xml` → **200 `text/xml` 233 B** (one URL, no auth screens, no localhost), raw `/` → **37,429 B with 1 `h1`, 141 words, 4 anchors**, one JSON-LD block (`Organization` + `WebSite` + `SoftwareApplication`, no commerce), absolute canonical and Open Graph. The landing route is prerendered by Chromium at build (`seo/prerender.mjs`, degrades to the shell without a browser) and the app still boots with `createRoot`. Performance: the Sentry SDK moved behind a dynamic import, the app shell and the notification bell became `lazy()`, and the catch-all vendor chunk was removed — **entry 736 → 514 KB**, **LCP 5.4 s → 1.1 s on the same server** and **0.6 s / performance 100 / SEO 100** on a compressing one. Gates: **176 files / 1,439 tests**, **9 e2e passed**, typecheck ×7, lint ×7, build ×7, `knip`, `format:check`. Open: a real origin, a host that serves the files unrewritten, and Chromium at build time; hreflang is deliberately absent because both languages share one URL.

### P13-T16 — Strix penetration test (installed, run, findings fixed)

- **Files:** `.agents/skills/strix/` (vendored, nine SKILL.md files + LICENSE + upstream README), `apps/api/src/lib/limiter-address.ts`, `apps/api/src/lib/{tenant-rows.ts,image-signature.ts}`, `apps/api/src/modules/auth/{routes.ts,service.ts}`, `apps/api/src/modules/demo/routes.ts`, `apps/api/src/modules/maintenance/service.ts`, `apps/api/src/modules/memberships/service.ts`, `apps/api/src/modules/invitations/{service.ts,invitations.integration.test.ts}`, `apps/api/src/modules/properties/{service.ts,properties.integration.test.ts}`, `apps/api/src/modules/attachments/{service.ts,attachments.integration.test.ts}`, `apps/api/src/modules/auth/service.integration.test.ts`, `apps/api/test/security.test.ts`, `apps/web/{vite.config.ts,test/dev-server-binding.test.ts}`, `packages/shared/src/errors.ts`, `.prettierignore`, `docs/security-audit/strix-run-1/`
- **Deliverable:** install the Strix skill in the repository, run it against the whole application (source + the running API and web client), fix every finding it validates, and prove each fix with both a regression test and a live re-test.
- **Verify:** the CLI and sandbox image are installed and proven on a control target; every confirmed finding is fixed at its root cause with a named regression test; each fix is re-tested against the running stack; and all project gates stay green.
- **Status:** ✅ done 2026-12-07 (`project.md` §57) — `strix-agent` 1.8.0 + sandbox 1.4.2 installed, nine skills vendored at `.agents/skills/strix/`. Harness proven first on a deliberately vulnerable control app: **2 validated findings with working PoCs** (SQLi + XSS). The real run (`standard`, source + `:4000` + `:5173`) completed with **5 confirmed findings, 0 Critical, 0 High**: reactivation privilege escalation (Medium 6.8), `X-Forwarded-For` rate-limit bypass on login/register/reset (Medium 6.5) and on the anonymous demo budget (Medium 5.3), a demo-quota race (Medium 4.3), and sockets surviving logout (Low 3.1). All five fixed at the root cause — the shared appointment check, a socket-derived limiter key, an advisory-locked quota, and eviction on logout — each with a regression test and a live re-test (403/429/exact-quota/socket-gate evidence in §57.5). Two further real defects fixed from static leads: a soft-deleted property could be renamed, and the documented five-image cap was never enforced. Two config-level defects blocked the scan and are fixed: Vite refused the container host with 403, and the API restart that silently did not restart. Gates: typecheck ×7, lint ×7, `format:check`, `knip`, build ×7, and per-package tests **shared 197 / contracts 6 / worker 94 / web 320 / db 219+17 / API 611** (581 passed, 30 skipped). Four files first reported `Hook timed out in 180000ms` in `beforeAll` (Testcontainers start under parallel load, no assertion ran); each was re-run alone and passed. Known limit: the free model route dispatched ~1/8 of its tool calls and the report marks 10 agents unfinished and 19 gaps; a paid-model re-run is the way to close that, and the artifacts are kept for diffing.

### P13-T17 — Final security audit (re-verification of both prior runs)

- **Files:** `docs/security-audit/final-2026-12-07/FINAL-AUDIT.md` (new, dated record), `project.md` §58, this file; `docs/security-audit/run-1/` and `docs/security-audit/strix-run-1/` are **read, never modified**
- **Deliverable:** re-audit the current tree against the 12-item checklist, re-verify every prior finding in code and by test/probe, record new findings with severity and evidence, and state a launch decision grounded in what was actually executed.
- **Verify:** each of the 22 run-1 and 5 Strix findings has a FIXED/STILL OPEN classification backed by file:line and, where feasible, a re-run test; executed suites and live probes are listed with real results; unverified production facts are marked NOT VERIFIED rather than assumed.
- **Status:** ✅ done 2026-12-07 (`project.md` §58) — **all 27 prior findings FIXED**, no regressions from remediation. Live re-confirmation: rotating `X-Forwarded-For` still yields `10×401 then 429` (login) and `3×201 then 429` (sandbox); 5 parallel creates at 23/25 end at exactly 25; sole-admin self-demotion `409 LAST_ADMIN`; cross-tenant reads `404`; technician PATCH/comment on a foreign request `403`; logout replay `401`; uploads reject HTML-as-PNG. Suites executed: API security/session/tickets 23, members 22, invitations 13, properties+attachments 22, auth 27, work-orders+SLA+categories 37, billing 14, preventive+realtime 10, env-security 5, db RLS 12, db jobs 12, **Playwright E2E 9/9** (both tenant-isolation journeys). New findings, none Critical/High: source maps published (65 files / 7.7 MB with original TS), no CSP/HSTS declared for the web origin, no dependency audit or SHA-pinned actions in CI, no backup/PITR runbook, public `/health/queues`, unthrottled export routes, unhardened prod compose, and a discovery-role `BYPASSRLS` mismatch (local role is `NOBYPASSRLS`). Decision **CONDITIONAL**: no Critical/High reachable in production application code, but four cheap deploy/process conditions must close first. Production edge behaviour, Neon PITR, R2 ACL and Cloudflare remain NOT VERIFIED; the audit is not a substitute for human review or automated DAST.

### P13-T18 — Close the audit's four launch conditions (F1–F4, F8)

- **Files:** `apps/web/public/theme-init.js`, `apps/web/{index.html,vite.config.ts}`, `apps/web/build/sourcemap-policy.ts`, `apps/web/src/lib/theme.ts`, `apps/web/test/{security-headers,audit-exceptions}.test.ts`, `vercel.json`, `infrastructure/docker/nginx.conf.template`, `scripts/security/{audit-gate.mjs,audit-exceptions.json}`, `package.json`, `pnpm-lock.yaml`, `.github/dependabot.yml`, `.github/workflows/{ci.yml,release.yml}`, `packages/db/sql/search.sql`, `packages/db/src/{role-inspection.ts,index.ts}`, `apps/worker/src/{main.ts,discovery-role.ts,discovery-role.test.ts}`, `docs/deployment/{backup-and-restore.md,production-demo.md}`, `docs/security-audit/final-2026-12-07/REMEDIATION.md`
- **Deliverable:** close the four cheap conditions the final audit set before it could say READY FOR REVIEW — no source maps in a release, a declared CSP/HSTS for the web origin without breaking the inline theme bootstrap, a dependency gate plus Dependabot plus SHA-pinned actions, and a backup/restore runbook proven by an executed drill — and turn the unverified discovery-role fact into a startup check that fails loudly.
- **Verify:** a default production build contains no `.map`; the header copies in `vercel.json` and all nginx blocks are identical and tested; the audit gate fails on a new high advisory and exits 0 with only the two accepted ones; the restore drill restores every object with matching counts and isolation; the worker refuses to boot on a non-bypass discovery connection; and every project gate stays green.
- **Status:** ✅ done 2026-12-09 (`project.md` §59) — **F1:** `SOURCE_MAPS` (default off) replaced `sourcemap: true`; a default build wrote **0** maps (was 65 files / 7.7 MB), and nginx now 404s `*.map`. **F2:** CSP/HSTS/XFO/Referrer-Policy/Permissions-Policy in `vercel.json` and the three nginx header blocks; the inline pre-paint theme script moved to `/theme-init.js` so `script-src 'self'` holds with no `unsafe-inline`; 6 tests compare the copies and parse the directives. **F3:** `pnpm audit:gate` exits 0 with two accepted high advisories (`drizzle-orm` 0.38.4, `zod` 3.x; review 2027-03-31) and one tolerated low; Dependabot covers npm and Actions; all 25 `uses:` lines in both workflows are SHA-pinned; `ws` 8.23.1 and `i18next` 26.7.2. **F4:** runbook + executed drill — 389 792 B dump restored in **2.70 s** with identical counts (42 tables, 39 policies, 36 forced-RLS, 41 migrations, 147 requests, 23 work orders, 166 users, 103 members, 319 events) and **0** cross-tenant rows as `fixflow_app`. The drill's first run failed on `unaccent()` under `pg_restore`'s empty `search_path`; qualifying it as `public.unaccent()` in `search.sql` fixed the 29 lost objects. **F8:** the discovery connection is checked at boot; live proof — worker with `fixflow_app` exits with the `DATABASE_URL_DISCOVERY` message, with the owner it logs `discovery role verified`. **Gates:** typecheck ×7 and lint ×7 exit 0; build ×7 exit 0 with **0** source maps in `apps/web/dist`; **1 461 tests / 179 files** — shared 197/20, contracts 6/1, db 219/24, api 611/67, web 329/49, worker 99/18 — all passing; `knip` clean (the classic `public/theme-init.js` is in its ignore list, since it is deliberately outside the module graph); `format:check` clean; `duplicates` **3.16%** against the 5% gate; `audit:gate` exit 0 (2 accepted high, 1 tolerated low, 0 blocking).
### P13-T19 — The hosted demo, and the two defects only a managed PostgreSQL exposes

- **Files:** `packages/db/src/database-roles.ts`, `packages/db/src/database-roles.test.ts`, `packages/db/sql/001_uuidv7.sql`, `packages/db/src/bootstrap-sql.test.ts`, `render.yaml`, `vercel.json`
- **Deliverable:** deploy the stack the plan has been describing — Neon, an always-running Redis, Cloudflare R2, Render for the API and the worker, Vercel for the web tier — run the migrations and the demo seed against the hosted database, and execute the walkthrough in `docs/deployment/production-demo.md` §9 so Phase 13's exit gate is closed by evidence rather than by a checklist.
- **Verify:** `/health/ready` and `/health/queues` answer 200 on the public API; a login through the Vercel origin sets a `HttpOnly; Secure` session cookie and `/auth/me` reads it back; an attachment survives a presign → upload → attach → signed-download round trip byte for byte; a second tenant's admin reads the first tenant's request as 404; the five declared headers arrive from the real edge; and the worker boots and finds cross-tenant work.
- **Status:** ✅ done 2026-12-10 (`project.md` §60) — deployed and proved live. **Two defects existed only on the provider**, because every local run is PostgreSQL 16/17 on Docker and the hosted project is 18: (1) `ALTER ROLE … NOSUPERUSER` raises `42501` on a managed provider whose owner is not a superuser — PostgreSQL requires the SUPERUSER attribute merely to *mention* it, even when the value would not change, so the first `preDeployCommand` failed on the live API exactly as it had locally; the demotion is now a guarded `DO` block per role that acts only on a role that is actually superuser, and still fails closed when it cannot demote; (2) `001_uuidv7.sql` issued `CREATE OR REPLACE FUNCTION uuidv7()`, which cannot replace a built-in it does not own — PostgreSQL 18 ships one in `pg_catalog`, so the backport is now created only when the built-in is absent (no default calls `public.uuidv7()` by name, so nothing changes on 18). Four regression tests pin both, and the fixes were proved by pushing a `0.3.1` image whose `preDeployCommand` ran all four migration phases on Neon. Evidence: `/health/ready` **200** `{database:ok, redis:ok}`; `/health/queues` **200** with all eight queues readable and `totalBacklog 0`; login **200** with `ff_session` `HttpOnly; Secure; SameSite`; `/auth/me` **200**; an Arabic PDF export **200** `application/pdf` 75 310 B `%PDF-1.4`; an attachment round trip presign **201** → upload **200** → attach **201** → signed URL to `fixflow-uploads.<account>.r2.cloudflarestorage.com/tenants/<tenant>/<upload>` → download **200**, 70 B, byte-identical, object confirmed in the bucket; `admin@garden.demo` reading tenant 1's request → **404**; CSP, HSTS, XFO, Referrer-Policy and X-Content-Type-Options all observed on the live Vercel origin; worker log `worker started` + `reminder sweep found work` (which is the discovery role reading across tenants). Gates re-run on this tree: typecheck ×7, lint ×7, `format:check`, `knip`, db **223/25**, full suite **1 468 tests / 181 files**. **One more defect was found by opening the deployed demo rather than by probing its API:** `vercel.json` declared the two proxy rewrites and no SPA fallback, so `/` answered 200 and every other path answered **404** at the edge — `/api/v1` was green throughout because those were the only rules. A final `/(.*)` → `/index.html` rewrite (last, so it cannot swallow `/api` or `/socket.io`) fixed it, three tests in `apps/web/test/vercel-rewrites.test.ts` pin the order and the fallback, and after the redeploy `/`, `/login` and `/app/dashboard` all answer 200. The browser journey then ran on production: Arabic RTL `/login`, `admin@nile.demo` signs in, and `/app/dashboard` renders all eleven modules with live counts from the hosted database. **Sentry followed the same day** (§60.7): the owner started an agent handoff, the CLI created `fixflow-api` / `fixflow-worker` / `fixflow-web`, a DSN is now set on every process (Vite re-baked for the web), and a genuine 500 from the deployed API — a deliberately invalid R2 secret behind a real S3 write — produced `FIXFLOW-API-1` carrying `release 0.3.1`, `environment production` and the request id the P13-T5 claim had only proved at a recording transport. The secret was restored, uploads answered 200 again, the issue was resolved, and the organization has no unresolved issues. `fixflow-web` and `fixflow-worker` are wired but unobserved, which is stated rather than claimed. **Open decision 2026-12-10:** readable web stack traces need source maps, and this release publishes none by design; the owner chooses between keeping the source private and uploading maps to Sentry only.

### P14 — The production demo dataset

- **Files:** `packages/db/src/demo/{support,dataset,seed,run,index}.ts`, `packages/db/src/demo/demo.integration.test.ts`, `packages/db/package.json`, `package.json`, `docs/demo.md` §5, `docs/deployment/production-demo.md` §12.4
- **Deliverable:** a repeatable, idempotent fixture for showing the product to a customer, an investor or a reviewer — two new tenants with 18 people across the product's real roles, 8 sites, 80 requests in every supported state, 58 work orders with checklists, comments, real image attachments, notifications and SLA clocks — written by a command that touches no other tenant and never fakes a file.
- **Verify:** a second run adds nothing; each tenant's rows are invisible inside the other's RLS context **through the runtime role**; every attachment row has matching bytes in the configured storage driver; the worker's reminder sweep finds seeded work and produces notifications; and the live API answers cross-tenant reads with 404.
- **Status:** ✅ done 2026-12-10 (`project.md` §61) — the brief was written in the vocabulary of a project tracker (projects, tasks, departments, "in review", PDF/CSV attachments), and none of those entities exist, so the intent was mapped onto `properties → maintenance_requests → work_orders → work_order_tasks` and the mapping is documented rather than implied. Counts: Acme 9 members / 4 sites / 40 requests / 29 work orders / 70 checklist items / 18 comments / 9 attachments / 106 notifications; Horizon 9 / 4 / 40 / 29 / 52 / 11 / 7 / 99. Evidence: 6 integration cases on real PostgreSQL (completeness, idempotency, RLS through `fixflow_app`, attachment bytes, reminder targets, purge guard); live transcript — ACME→HORIZON `404` in both directions, comments `404`, dashboard open 26 / overdue 13 / critical 5, attachment signed R2 GET `200 image/png`, auditor read `200` and create `403`; deployed worker log `reminder sweep found work` targets 45 → 23 and `work_order_reminder` rows it produced itself (not seeded). Three defects found by doing it: a dashboard 23/26 overdue (targets raised to 3 d / 5 d), the SLA scan escalating a fixture a level per pass (69 notifications in ten minutes — overdue rows now seeded already breached at level 1 with a month of next-check), and an isolation test that passed for the wrong reason because it read through the superuser owner connection (now `fixflow_app`, plus an assertion that no tenant context returns zero rows). Gates: typecheck ×7, lint ×7, `format:check`, `knip`, **182 files / 1 474 tests** (db 229/26).

### P15 — Signup without an inbox, and the banner that explains it

- **Files:** `render.yaml`, `apps/web/src/components/layout/demo-banner.tsx`, `apps/web/src/components/layout/demo-banner.test.tsx`, `apps/web/src/app/root-layout.tsx`, `apps/web/src/i18n/locales/{ar,en}.json`, `apps/web/src/i18n/screens.test.ts`, `docs/deployment/production-demo.md` §12.5
- **Deliverable:** a hosted demo where a stranger can create an account, sign in immediately, and be told in the interface why no email arrived — instead of an account that exists and can never be used.
- **Verify:** register `201` with `requiresEmailVerification: false`, immediate login `200`, `/demo/status` `200 {"demoMode": true}`; then the same journey from a real browser; and the banner visible on the landing page, the auth screens and inside the workspace, in both languages, dismissible for the session.
- **Status:** ✅ done 2026-12-10 (`project.md` §62) — the deployment carried `MAIL_DRIVER=none` with `DEMO_MODE=false`, so registration queued a verification message the worker correctly dropped: every gate was green and signing up was broken. Both services and `render.yaml` now set `DEMO_MODE=true`, which makes `AuthService` create the account already verified, queue no message, and disable the in-process mail queues. `DemoBanner` reads `GET /demo/status` (never a build-time flag), renders nothing while the answer is in flight, mirrors itself in Arabic through logical properties, and lives in `demo.banner.*` in both catalogues. Verified end to end from a browser: note on `/register` → submit → `/login?created=1` → sign in → `/join`, then the probe account deleted. Gates: typecheck ×7, lint ×7, `format:check`, `test` **1 479** (web 337, +5), and **`knip` failed first** with 18 unused exports in the P14 demo module — an export is a promise, and that module had made eighteen nobody asked for; the dead helper is deleted and its spec types are local to `dataset.ts`.

### P16 — The specification set and the README

- **Files:** `tools/docs/{srs_style,content_part1,content_part2,content_part3,build_srs}.py`, `docs/deliverables/` (29 documents + `backend.pdf` + `assets/`), `docs/assets/readme/banner.svg`, `docs/images/{register-demo-banner,sla-overdue}.png`, `README.md`
- **Deliverable:** the documentation a stranger can read — an SRS set with an ERD, a use-case model, an architecture figure and a delivery timeline, plus a README that opens with the live deployment instead of apologising for its absence.
- **Verify:** all 29 files regenerate from one command; every document carries the same cover, footer and page number; the four figures are real PNGs rendered from Mermaid definitions and are embedded where the text refers to them; every path the README references exists in the commit.
- **Status:** ✅ done 2026-12-10 (`project.md` §63) — 29 documents generated by `python tools/docs/build_srs.py` from a shared builder, ~14 000 words with a median of ~480 per file, each a section rather than a padded volume. Figures are Mermaid → PNG, so they cannot drift from the prose; the first ERD rendered at 4 555 px wide (≈3 pt labels) and the first use-case at 5 149 px tall, which forced a domain map plus a table of the 41 tables and a two-column use-case layout. The README gained the animated SVG banner, the live-deployment table, the architecture figure and two new screenshots — and, more importantly, lost three stale claims it had been making: a "no public demo URL" bullet, a test count from two phases ago (`1461 / 179` → `1 479 / 183`), and `PostgreSQL 17` stated as if it were the only version. **Not verified:** no human or model visual pass over the rendered Word pages — validation was structural (paragraph/table counts, embedded images, a 3-page PDF conversion), so a page-by-page review is the next step.

### Phase 13 — Exit verification

**✅ closed 2026-12-10.** Live demo URL returns 200 and the shell renders; login with the seeded demo credentials works through the deployed origin; `/health/ready` and `/health/queues` are green; the request lifecycle, an Arabic PDF export, an R2 attachment round trip and a cross-tenant 404 were executed on production (§60 in `project.md` records every status code). Sentry is wired but **not provisioned** — no DSN is configured on any process, which is a supported state (`SENTRY_DSN` empty = telemetry off), so "Sentry shows no unresolved errors" cannot yet be claimed either way. Still open: a verified email sending domain (the worker runs `MAIL_DRIVER=none` until then), Neon PITR confirmation from the console, and a paid-model DAST re-run.

---

## 5. Cross-Cutting Test Matrix (must exist by P12)

| Area        | Required tests                                                        |
| ----------- | --------------------------------------------------------------------- |
| Tenancy     | 9 RLS cases (P3-T3) incl. pool reuse and composite FKs                |
| Permissions | deny-wins, no escalation, 404 for out-of-scope (P3-T2/T9)             |
| Sessions    | revocation on reset/password change/removal/deactivation              |
| Workflow    | transition table, optimistic locking, reopen window, last-admin guard |
| SLA         | pause/resume, versioning, catch-up, dedupe, DST                       |
| Files       | magic bytes, HEIC/EXIF, TTL cleanup, presigned expiry                 |
| i18n        | mixed direction, digits, language switch preserving state             |
| Search      | Arabic normalization (4 script forms + digits)                        |
| Exports     | CSV injection escaping, Arabic PDF shaping                            |
| Realtime    | cross-tenant denial, internal-note leakage                            |
| Money       | rounding, state machine, overpayment                                  |
| Demo        | quotas, email disabled, sandbox expiry                                |

---

## 6. Definition of Done (project-level, from the floor plan §22)

- Sign in and work inside an authorized organization.
- Tenant A cannot reach Tenant B via API, SQL, cache keys, sockets, or jobs.
- Requester creates a request with photos; manager prioritizes and assigns; technician logs and resolves; SLA deadlines computed and overdue surfaced.
- Activity timeline visible; notifications delivered asynchronously.
- Dashboard metrics reflect stored data.
- Arabic/English, RTL/LTR, light/dark all work.
- Critical flows have automated tests; CI enforces quality and build.
- Documented local start; deployed demo with safe demo data.
- Architecture, database, API, deployment docs + ADRs present.
- Limitations stated honestly (no Stripe gateway, no custom domain unless added, no audit log yet, no calendar view).

---

## 7. Progress Tracker

| Phase                          | Status                                                                                                                                                  | Exit verified on |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| P0 Monorepo & tooling          | ✅ done & verified                                                                                                                                      | 2026-11-26       |
| P1 Backend foundation          | ✅ done & verified                                                                                                                                      | 2026-11-26       |
| P2 Frontend foundation         | ✅ done & verified                                                                                                                                      | 2026-11-26       |
| P3 Auth & RLS spine            | ✅ done & verified                                                                                                                                      | 2026-11-27       |
| P4 Properties & assets         | ✅ done & verified                                                                                                                                      | 2026-11-28       |
| P5 Requests slice              | ✅ done & verified                                                                                                                                      | 2026-11-28       |
| P6 Work orders & technician    | ✅ done & verified                                                                                                                                      | 2026-11-28       |
| P7 SLA engine                  | ✅ done & verified                                                                                                                                      | 2026-11-29       |
| P8 Notifications & realtime    | ✅ done & verified                                                                                                                                      | 2026-11-30       |
| P9 Dashboard, reports, search  | ✅ done & verified                                                                                                                                      | 2026-12-01       |
| P10 Admin, vendors, preventive | ✅ done & verified                                                                                                                                      | 2026-12-03       |
| P11 Billing                    | ✅ done & verified                                                                                                                                      | 2026-12-03       |
| P12 Testing & quality          | ✅ done & verified (T1–T5; hosted run 47525377385 green)                                                                                                | 2026-12-05       |
| P13 DevOps & demo              | 🟨 in progress (T1 Dockerfiles ✅; T2 compose profile ✅; T3 image publish ✅; T4 deployment config ✅; T5 observability ✅; T6 seed + sandbox ✅; T7 docs ✅; T8 map ✅; T9 architecture diagnosis ✅; T10 purged-tenant job safety ✅; T11 closing audit ✅; T12 inbox-free demo registration + mail driver ✅; T13 SEO audit ✅; T14 architecture stabilization ✅; T15 SEO remediation ✅; T16 Strix pentest ✅; T17 final audit ✅; T18 audit launch conditions F1–F4/F8 ✅ — tasks complete; phase exit gate (live demo) open, and the four account-side confirmations remain: Neon PITR, deployed role attributes, live edge headers, paid DAST) | —                |

Status legend: ⬜ not started · 🟨 in progress · ✅ done & verified · ⛔ blocked (note why in `project.md`).

---

## 8. Known Risks and Mitigations

| Risk                                 | Mitigation                                                                                                |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| shadcn/Tailwind v4 tooling churn     | Verified in P2-T2; fall back to Tailwind 3.4 with a recorded ruling                                       |
| RLS + Drizzle transaction ergonomics | Isolated in `withTenant()` (P3-T3); all repositories take the tx handle, never the pool                   |
| Cross-site cookies in deployment     | Web-origin `/api` proxy in dev and prod (R13); socket ticket auth (R14)                                   |
| Puppeteer memory on Render           | Concurrency cap + browser reuse (P9-T4); PDF job isolated in the worker                                   |
| HEIC decoding availability           | Verified in P4/P5 on the target runtime; if unavailable, reject HEIC with a clear message and document it |
| Scope breadth ("everything")         | Phase gates; vertical slice first; billing/gateway deferred                                               |
| Arabic PDF shaping                   | Dedicated test + Arabic sample fixture (P9-T4)                                                            |
| Neon RLS bypass by default role      | `fixflow_app` role created by script + automated `rolbypassrls` assertion (P1-T5, P3-T3)                  |
