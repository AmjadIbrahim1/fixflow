# FixFlow

**Maintenance operations, under control.**

A multi-tenant maintenance and service-management platform for property managers, residential
compounds, and office buildings: a resident reports an issue, the operations team triages it, a
technician does the work against an SLA, and the manager watches the numbers.

<p align="center">
  <img src="docs/assets/readme/banner.svg" alt="FixFlow — maintenance operations, under control" width="100%">
</p>

<p align="center">
  <a href="https://fixflow-amjadibrahim218-3119s-projects.vercel.app"><img alt="Live demo" src="https://img.shields.io/badge/Live%20demo-open-0f766e?style=flat-square"></a>
  <img alt="Typecheck" src="https://img.shields.io/badge/typecheck-7%20packages-0f766e?style=flat-square">
  <img alt="Tests" src="https://img.shields.io/badge/tests-1%20479%20%C2%B7%20183%20files-0f766e?style=flat-square">
  <img alt="Lint" src="https://img.shields.io/badge/lint-zero%20warnings-0f766e?style=flat-square">
  <img alt="Isolation" src="https://img.shields.io/badge/isolation-row--level%20security%20%2B%20composite%20FKs-0b3f3c?style=flat-square">
  <img alt="Locales" src="https://img.shields.io/badge/locales-ar%20%2B%20en%20(RTL)-0b3f3c?style=flat-square">
</p>

This is a portfolio build written to production standards. Where something is not finished, this
README says so instead of showing a screenshot of it.

---

## Live deployment

|                   |                                                                                  |
| ----------------- | -------------------------------------------------------------------------------- |
| **Web app**       | <https://fixflow-amjadibrahim218-3119s-projects.vercel.app>                      |
| **API**           | <https://fixflow-api-0l3s.onrender.com> — `/health/ready`, `/health/queues`      |
| **Sign in**       | `owner@acme.example.com` · `FixFlow!Demo2026`                                    |
| **Second tenant** | `owner@horizon.example.com` — same password, and it can see nothing of the first |

The demo runs in **demo mode**: email delivery is wired but switched off, so accounts are activated
immediately and a banner on every page says why. Both tenants are seeded
(`pnpm demo:seed`) with 9 people each, 4 sites, 40 requests in every supported state, 29 work orders,
comments, real image attachments and a live notification mix.

---

## Screenshots

|                                                                  |                                                                              |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| ![The landing page](docs/images/landing-ar.png)                  | ![The operations dashboard](docs/images/dashboard-ar.png)                    |
| The landing page (Arabic, light)                                 | The dashboard: open requests, overdue SLA, workload                          |
| ![The request queue](docs/images/requests-ar.png)                | ![A request with its timeline](docs/images/request-detail-ar.png)            |
| The request queue with SLA badges                                | One request: status, evidence, and the activity timeline                     |
| ![The dashboard in dark mode](docs/images/dashboard-ar-dark.png) | ![The dashboard in English](docs/images/dashboard-en.png)                    |
| The same dashboard, dark                                         | The same product, English and LTR                                            |
| ![The overdue queue](docs/images/sla-overdue.png)                | ![Registration on the demo deployment](docs/images/register-demo-banner.png) |
| The overdue queue: what the SLA engine has flagged               | Registration in demo mode, with the notice that explains the email state     |

Captured from the seeded demo tenant with Playwright; the script is deliberately not in the
repository because it is a documentation tool, not a gate.

---

## The services behind the demo

The screenshots above are the product; these four are what it runs on. Each is a provider console of
the live deployment, captured on **2026-12-10** with the demo serving traffic, so the deployment this
README claims can be checked against the dashboards instead of taken on trust. The narrative runbook —
what was created, in what order, and the two defects only a managed PostgreSQL exposed — is
[`docs/deployment/production-demo.md`](docs/deployment/production-demo.md), §12.

|                                                                                          |                                                                                                      |
| ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| ![The Render dashboard listing three services](docs/images/ops-render-services.png)      | ![The Neon branch overview for the fixflow project](docs/images/ops-neon-branch.png)                 |
| **Render** — three services, all _Available_, in Virginia                                | **Neon** — project `fixflow`, branch `main` (default), one database and one compute                  |
| ![The Upstash console for the FixFlow Redis database](docs/images/ops-upstash-redis.png) | ![The Sentry All Projects page with the three FixFlow projects](docs/images/ops-sentry-projects.png) |
| **Upstash** — the `FixFlow` Redis database, global on `eu-central-1`, free tier          | **Sentry** — one project per process: `fixflow-api`, `fixflow-worker`, `fixflow-web`                 |

- **Render** runs the two processes: `fixflow-api-0l3s` (the web service behind the API link above,
  whose `/health/ready` and `/health/queues` probes are the ones listed under [Live deployment](#live-deployment))
  and `fixflow-worker-0l3s` (the BullMQ worker and the SLA scan), both from pinned image tags.
  `fixflow-redis` is the key-value instance the demo ran on before the move to Upstash
  ([§12.6](docs/deployment/production-demo.md)); it is still listed, and idle.
- **Neon** is the database: PostgreSQL **18** in `us-east-2`, on the `main` branch — the same engine
  and version as the demo, and the reason the runbook's first `preDeployCommand` had to be fixed for
  a non-superuser owner.
- **Upstash** holds the sessions, the rate-limit counters and the eight BullMQ queues over
  `rediss://` with eviction disabled. At capture: **17K of 500K** monthly commands, **111 KB of
  250 MB** storage, **1 MB of 10 GB** bandwidth, `$0.00` — the command counter is the one to watch,
  because BullMQ polls continuously.
- **Sentry** has one project per process, with the SDKs, release tags and PII scrub wired, but **no
  DSN on the hosted demo** — which is why the projects read _No activity yet._ and zero
  transactions. That is the documented state in §12, not an unfinished integration: the switches are
  `SENTRY_DSN` on both Render services and `VITE_SENTRY_DSN` at build time on Vercel, and the same
  code reports to the three projects as-is once they are set.

Two caveats on reading the images. The counters are point-in-time and free-tier, so they show that
the deployment exists and is idle rather than how it scales; and a dashboard is not a test. What is
tested is the code — `pnpm test:coverage`, the E2E journeys and the CI checks under
[Checks](#checks). If you would rather ask the deployment than look at it, both probes answer without
authentication: when this was written `/health/ready` returned `{"database":"ok","redis":"ok"}` and
`/health/queues` the eight queues with `"totalBacklog":0`.

---

## Architecture

<p align="center">
  <img src="docs/deliverables/assets/architecture.png" alt="FixFlow architecture: browser, edge, API, worker, database, Redis, object storage" width="100%">
</p>

Two processes, one database. The browser holds no authority: every permission decision and every
tenant boundary is enforced on the server, and the database enforces the tenant boundary again
underneath it with row-level security. Everything slow — notification batching, the SLA scan, the
reminder sweep, PDF and CSV exports — is a queue job in the worker, so a request never waits for it.
The reasoning behind each line is in [`docs/architecture/`](docs/architecture) and
[`docs/decisions/`](docs/decisions).

---

## Status

| Area                    | What exists                                                                                                                                                                                                                                                                            |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Accounts**            | Register → verify by email → sign in, password reset, email change confirmed from both sides, sessions in Redis with immediate revocation                                                                                                                                              |
| **Tenancy**             | Self-serve organization creation, public directory search, join request + approval, one active membership per user, roles with **deny-wins** permissions, per-request permission checks                                                                                                |
| **Isolation**           | `tenant_id` on every tenant table, `ENABLE` + `FORCE` row-level security, composite foreign keys, a runtime role that cannot bypass RLS, and a suite that attacks all of it on real PostgreSQL ([how it works](docs/architecture/tenancy.md))                                          |
| **Properties**          | Properties → buildings → units, unit members (owner/tenant/occupant, one primary), soft delete with restore, keyset pagination                                                                                                                                                         |
| **Assets**              | Per-property or per-unit equipment, retire vs delete, serial uniqueness per tenant, maintenance history per asset                                                                                                                                                                      |
| **Requests**            | Raise with photos, per-tenant code, category-suggested priority, filters in the URL, public/internal comments, activity timeline, edit before settlement, cancel with a reason, reopen inside 7 days                                                                                   |
| **Work orders**         | Several jobs per request, lead/helper assignment with availability warnings and an open-order cap, checklists that record who and when, work logs, optimistic locking, request status derived from its orders                                                                          |
| **Service levels**      | Versioned policies (saving supersedes), absolute-UTC deadlines, pause while on hold, a badge on every list and detail, an overdue queue, and a worker scan that escalates through a bounded three-level ladder                                                                         |
| **Technician**          | A “my work” queue grouped by what needs attention, start / waiting-for-parts / complete, checklist with who ticked it and when, work logs, photo evidence                                                                                                                              |
| **Board**               | Table/board switch on the queue, pointer and keyboard drag between statuses, an optimistic move that rolls back when the server refuses it                                                                                                                                             |
| **Queue & email**       | BullMQ with an idempotent database claim committed in the same transaction as the work, a dead-letter queue, per-queue retry/backoff, SIGTERM drain, and a worker that renders bilingual (AR/EN) email and delivers through Resend (or SMTP, or nothing at all), flagging hard bounces |
| **Notifications**       | An inbox per member and a preference matrix per person; rows written inside the mutation transaction, email batched per request, duplicates impossible through a unique dedupe key                                                                                                     |
| **Realtime**            | One socket per tab authenticated with a one-time ticket, tenant/user/staff rooms, audience-filtered events (an internal note never reaches a resident), TanStack Query invalidation on every event                                                                                     |
| **Reminders**           | A five-minute sweep nudges an unacknowledged assignee inside the priority window, escalates after a second window, flags a silent order, reminds the requester at day 3 and closes unconfirmed work at day 7                                                                           |
| **Dashboard & reports** | Live counts, overdue queue, per-technician workload (cached per tenant, invalidated by writes), CSV export (streamed or as a queued job above the row cap), and an Arabic-shaped PDF report through Chromium                                                                           |
| **Admin**               | Role editor with a permission matrix and duplication, members and invitations, organization settings/rename/deletion, and a vendor module with quotes awaiting a decision                                                                                                              |
| **Preventive**          | Recurring schedules with calendar or completion anchoring, one request per missed cycle, generated by the worker                                                                                                                                                                       |
| **Billing**             | Invoices from a work order, EGP-only `numeric(12,2)` money, a state machine with reasoned voids, payments that cannot overpay, and an immutable PDF snapshot verified by hash                                                                                                          |
| **API**                 | REST under `/api/v1`, Zod-validated, OpenAPI 3.1 + Swagger UI generated from the same contracts, `x-request-id` on every response ([conventions](docs/api/conventions.md), [ERD](docs/database/erd.md))                                                                                |
| **Operations**          | Docker images, a production compose profile, Render/Vercel blueprints, Sentry with release tags and a PII scrub, a queue-backlog probe, and an expiring public sandbox ([demo](docs/demo.md), [observability](docs/observability.md))                                                  |
| **Quality**             | 1 479 tests across 183 files, 80% coverage floors on the domain packages, 9 Playwright journeys, and five required CI checks ([docs/ci.md](docs/ci.md))                                                                                                                                |

Not built, and not pretended otherwise:

- **A payment gateway.** Billing is internal and EGP-only; the gateway is a documented stub.
- **An audit log**, except the minimal impersonation record; **a calendar view**; **a custom domain**
  (the `/api` proxy keeps the session cookie first-party without one).
- **Multi-organization membership per user.** The schema allows it; the service enforces one active
  membership, and there is no organization switcher.
- **A "try the sandbox" button.** The endpoint and the docs exist; the web screen does not.

The plan and the full history are in [`docs/planning/Plan.md`](docs/planning/Plan.md) and
[`docs/planning/project.md`](docs/planning/project.md).

---

## Stack

**Frontend** React 19 · Vite · TypeScript · React Router · Tailwind v4 · Radix + shadcn-style
primitives · TanStack Query · TanStack Table · Zustand · React Hook Form + Zod · i18next

**Backend** Node 22 (ESM) · Express 5 · TypeScript · Zod · Drizzle ORM + `pg` · PostgreSQL
(17 in the compose profile, 18 in the hosted demo) · Redis (sessions, rate limits, queues) · BullMQ ·
Socket.IO · nodemailer/Resend · Argon2 · Pino · zod-to-openapi + Swagger UI

**Quality** Vitest · Supertest · Testcontainers · Testing Library · Playwright · ESLint · Prettier ·
husky + lint-staged + commitlint · GitHub Actions

---

## Repository layout

```text
fixflow/
├── apps/
│   ├── api/          Express 5 HTTP API
│   ├── web/          React + Vite frontend
│   └── worker/       BullMQ queues + the SLA breach scan
├── packages/
│   ├── contracts/    Zod schemas shared by the API and the client
│   ├── db/           Drizzle schema, migrations, withTenant(), seeds, test factories
│   ├── shared/       error catalogue, UUIDv7, permission catalog, pure domain logic
│   └── config/       shared TypeScript and ESLint presets
├── infrastructure/   compose profiles (development, production) and the Dockerfiles
├── docs/             architecture · api · database · deployment · decisions · ar · planning
├── e2e/              Playwright journeys
└── .github/workflows/
```

---

## Running it locally — five steps

Requires Node 22, pnpm 10, and Docker.

```bash
docker compose -f infrastructure/compose/docker-compose.yml up -d   # Postgres 5433, Redis 6379
cp .env.example .env && openssl rand -base64 32                     # put the output in SESSION_SECRET
pnpm install
pnpm db:migrate && pnpm db:seed                                     # schema, roles, grants, demo data
pnpm demo:seed                                                      # the two large demo tenants (optional)
pnpm dev                                                            # API :4000, worker, web :5173
```

Open <http://127.0.0.1:5173> and sign in with `admin@nile.demo` / `FixFlow!Demo2026`. The rest of the
demo accounts — including the second organization that proves isolation — are in
[`docs/demo.md`](docs/demo.md). The Arabic walk-through of the same steps is
[`docs/ar/quick-start.md`](docs/ar/quick-start.md).

`pnpm dev` first compiles the three workspace packages (`shared`, `contracts`, `db`) and then starts
the API, the worker, and the web app in watch mode — about ten seconds on a first run. It has to:
the API imports those packages' build output, and `db:migrate`/`db:seed` do the same, so a fresh
clone never fails on a missing `dist`.

The web dev server proxies `/api` to the API, which keeps the session cookie first-party without a
custom domain. Emails are **queued** by the API and rendered and delivered by the **worker**:
`MAIL_DRIVER` chooses the transport — `resend` (the demo's setting, delivered through the API key in
`.env`), `smtp` for a Mailpit you run yourself, or `none` to send nothing. With `DEMO_MODE=true`
registration does not depend on any of them: the account is created already confirmed, which is what
the register screen tells the visitor. Both processes read the same root `.env` in development.

API documentation: <http://127.0.0.1:4000/api/v1/docs> (document JSON at `/api/v1/openapi.json`).

---

## Checks

Every one of these runs in CI and passes on `main`:

```bash
pnpm format:check      # prettier
pnpm -r lint           # eslint, zero warnings allowed
pnpm -r typecheck      # seven packages
pnpm test:coverage     # the whole suite plus the 80% domain floor
pnpm -r build          # contracts, db, shared, api, worker, vite build
pnpm knip              # dead files, exports, and dependencies
pnpm e2e               # Playwright against the seeded stack
```

The five required checks, their job names, local equivalents, and the E2E setup are documented in
[`docs/ci.md`](docs/ci.md).

Errors, request ids, the PII scrub, and the two alerts are documented in
[`docs/observability.md`](docs/observability.md). Demo credentials, both demo organizations, and the
expiring sandbox are in [`docs/demo.md`](docs/demo.md).

The database suites start a disposable PostgreSQL container (Testcontainers) and apply the **product's
own** migrations and bootstrap SQL, so a suite cannot pass against a schema nothing deploys.

---

## Architecture map

[`floorplan/index.html`](floorplan/index.html) is an interactive map of this repository, generated
with the `floorplan` skill vendored at [`.agents/skills/floorplan/`](.agents/skills/floorplan/SKILL.md)
(upstream: [haydenschmitty/floorplan](https://github.com/haydenschmitty/floorplan)): every subsystem,
module, file and HTTP route as a card, with the imports and API calls between them drawn on the
board, three narrated flows (a request raised, a job closed, an SLA breach escalated), and a
"Start here" tour. Open it in a browser — it is one self-contained file with no server.

It covers **all 628 mapped files** (0 unassigned), with hand-written summaries for every subsystem,
module, flow and tour stop, and a name plus a one-sentence description for every file and every
route. Regenerate from the repository root:

```bash
node .agents/skills/floorplan/scripts/refresh.mjs .   # after code changes
node .agents/skills/floorplan/scripts/build.mjs .     # rebuild graph.json + index.html
node .agents/skills/floorplan/scripts/open.mjs .      # serve it at 127.0.0.1:4378
```

---

## Architecture diagnosis

The `archify` skill ([`.agents/skills/archify/`](.agents/skills/archify/SKILL.md), upstream
[tt-a1i/archify](https://github.com/tt-a1i/archify)) reads the working tree with the bundled
TypeScript parser and produces a **source-backed diagnosis**: an interactive Atlas of the module
dependency graph, detected cycles, configured layer checks, complexity hotspots, and a copy-ready task
for every finding.

Its report is `.archify/<run>/analysis/repo.analysis.html`; the run performed in this workspace
analysed **361 files** (192 more were excluded by role as tests or generated code, 0 parse errors) and
reported **43 findings — 4 errors, 6 warnings, 33 informational**:

- `apps/api/src/openapi/paths/*` ⇄ `apps/api/src/openapi/registry.ts` — an 18-file import cycle;
- `packages/shared/src` ⇄ `packages/shared/src/email`, `apps/worker/src` ⇄ its `processors/`, and
  `apps/web/src/components` ⇄ `apps/web/src/features` — package-level cycles (the last one spans 95
  files and is structural, not accidental);
- five complexity hotspots, the largest being `createApiRouter` at cyclomatic complexity 65.

Regenerate (the second command serves the live workbench — the static page cannot start local
analysis on its own):

```bash
node .agents/skills/archify/bin/archify.mjs code-analysis prepare . --out .archify/report \
  --language ts --locale en --config .archify/analysis.config.json
node .agents/skills/archify/bin/archify.mjs start . --out .archify/report --language ts
```

`.archify/analysis.config.json` keeps the defaults and adds this repository's local exclusions
(`.tmp`, `.dev-logs`, `.agents`, `floorplan`, artifacts). The generated report is not committed;
only the config is.

---

## Security testing (Strix)

The `strix` skill set ([`.agents/skills/strix/`](.agents/skills/strix/penetration-testing-with-strix/SKILL.md),
upstream [usestrix/strix](https://github.com/usestrix/strix)) runs autonomous pentest agents that
exploit and prove what they report — a working proof-of-concept per finding instead of a signature
match. It was run against this repository (**source + the running API and web client**) on
2026-12-07: **5 confirmed findings, no Critical, no High**, all fixed at the root cause with a
regression test and a live re-test — reactivation privilege escalation, an `X-Forwarded-For`
rate-limit bypass on login/registration/reset and on the anonymous demo budget, a demo-quota race,
and sockets surviving logout.

The report and every per-finding file are committed under
[`docs/security-audit/strix-run-1/`](docs/security-audit/strix-run-1/penetration_test_report.md)
(`penetration_test_report.md`, `vulnerabilities/*.md`, `findings.sarif`, `coverage.json`). Re-running
needs Docker and an LLM key, and the CLI is not a project dependency:

```bash
uv tool install strix-agent                     # or: curl -sSL https://strix.ai/install | bash
docker pull ghcr.io/usestrix/strix-sandbox:1.4.2  # the first run pulls it automatically
export STRIX_LLM="openai/<model>" LLM_API_BASE="<endpoint>/v1" LLM_API_KEY="<key>"
strix -n -t ./ -t http://host.docker.internal:4000 -t http://host.docker.internal:5173 \
  -m standard --max-budget 12 --instruction-file ./scan-instructions.txt
```

The `openai/` prefix on the model name is what keeps a custom `LLM_API_BASE` in use; without it a
prefixed provider id (e.g. `deepseek/…`) is routed to that provider's own API instead.
`apps/web/vite.config.ts` allows `host.docker.internal` so a containerized run can reach the dev
server — without it Vite answers `403 Blocked request` before the app loads.

---

## How tenancy works (the short version)

1. The session is an opaque id in an `HttpOnly` cookie; the server resolves the caller and their
   **membership row** on every request. The tenant is never accepted from a body, query string, or
   header — a request that names one is refused with `400 TENANT_IN_BODY`.
2. Service queries run inside `withTenant(tenantId, tx => …)`, which sets `app.current_tenant`
   **transaction-locally**. A session-scoped setting would survive on a pooled connection and leak the
   previous tenant into the next request.
3. Every tenant table has row-level security `ENABLE`d **and** `FORCE`d, with one identical policy, so
   a query that forgets its `WHERE` still returns only the current tenant's rows.
4. Critical relationships use **composite foreign keys** on `(tenant_id, id)`, so a child row cannot
   reference a parent in another tenant even if the service layer has a bug.
5. The runtime role (`fixflow_app`) is `NOBYPASSRLS` and not the table owner; a test asserts it.

Tenant isolation is not asserted once, it is attacked: cross-tenant reads, writes, deletes, inserts,
composite-FK references, missing context, invalid context, and pooled-connection reuse each have their
own test. The full explainer, including the two narrow escapes the worker needs, is
[`docs/architecture/tenancy.md`](docs/architecture/tenancy.md).

---

## Decisions

The six architectural decisions are recorded as ADRs:

| ADR                                                  | Decision                                    |
| ---------------------------------------------------- | ------------------------------------------- |
| [0001](docs/decisions/0001-modular-monolith.md)      | A modular monolith, not microservices       |
| [0002](docs/decisions/0002-postgres-and-drizzle.md)  | PostgreSQL + Drizzle, one driver            |
| [0003](docs/decisions/0003-shared-schema-tenancy.md) | Multi-tenancy on a shared schema            |
| [0004](docs/decisions/0004-rls-as-enforcement.md)    | Row-level security as the enforcement point |
| [0005](docs/decisions/0005-sessions-over-jwt.md)     | Server sessions in Redis, not JWT           |
| [0006](docs/decisions/0006-rest-and-openapi.md)      | REST + OpenAPI, not tRPC                    |

---

## Documentation

The full specification set lives in [`docs/deliverables/`](docs/deliverables) — **29 documents** in
Word and PDF, generated from one styled builder (`python tools/docs/build_srs.py`) so the cover,
typography and table treatment are identical in all of them:

| Group                  | Documents                                                                                                                                                                                                                           |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Product definition** | Purpose · Intended Audience · Product Perspective · Product Functions · User Classes and Characteristics · Glossary                                                                                                                 |
| **Requirements**       | Non Functional Requirements · Software Quality Attributes · Business Rules · Design and Implementation Constraints · Assumptions and Dependencies                                                                                   |
| **Design**             | Architecture · [ERD](docs/deliverables/ERD.docx) · [Use Case Diagram](docs/deliverables/Use%20Case%20Diagram.docx) · Front-end Timeline · Hardware/Software/Communication Interfaces · [backend.pdf](docs/deliverables/backend.pdf) |
| **Delivery**           | Implementation Plan · Deployment Plan · Testing Document · Project Documentation · Risk Register · Release Notes                                                                                                                    |
| **For people**         | Proposal · User Documentation · User Manual                                                                                                                                                                                         |
| **Reference**          | Reference · Document Conventions                                                                                                                                                                                                    |

The engineering notes stay in [`docs/`](docs): [`architecture/`](docs/architecture),
[`database/`](docs/database), [`deployment/`](docs/deployment), [`security-audit/`](docs/security-audit),
[`demo.md`](docs/demo.md), [`observability.md`](docs/observability.md) and the
[delivery log](docs/planning/project.md) with every defect and reversal.

---

## Conventions

- **ESM everywhere**, `module: NodeNext`, `.js` specifiers in backend relative imports.
- **One ORM** (Drizzle) and **one driver** (`pg`).
- **One client-state library** (Zustand); server state belongs to TanStack Query.
- **Arabic is the default locale.** Every user-facing string goes through i18next, and the catalogue
  is tested for ar/en parity, emptiness, and "English copied into Arabic".
- **RTL uses logical properties** (`ms-*`, `me-*`, `ps-*`, `pe-*`, `start-*`), never `left`/`right`.
- **Status and priority are never colour alone** — icon or label always accompanies it.
- **Errors are `{ error: { code, message, details?, requestId } }`** with stable machine codes; the
  interface translates by `code`, never by rendering the server's prose.

---

## License

Not licensed for reuse. Portfolio project.
