# FixFlow

**Maintenance operations, under control.**

A multi-tenant maintenance and service-management platform for property managers, residential
compounds, and office buildings: a resident reports an issue, the operations team triages it, a
technician does the work against an SLA, and the manager watches the numbers.

This is a portfolio build written to production standards — not a prototype. Where something is not
finished, this README says so instead of showing a screenshot of it.

---

## Status

Built and tested today:

| Area               | What exists                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Accounts**       | Register → verify by email → sign in, password reset, email change confirmed from both sides, sessions stored in Redis with immediate revocation                                                                                                                                                                                                                                                                                                                                                       |
| **Tenancy**        | Self-serve organization creation, public directory search, join request + approval, one active membership per user, roles with **deny-wins** permissions, per-request permission checks                                                                                                                                                                                                                                                                                                                |
| **Isolation**      | `tenant_id` on every tenant table, `ENABLE` + `FORCE` row-level security, composite foreign keys, a runtime role that cannot bypass RLS, and a test suite that proves all of it on real PostgreSQL                                                                                                                                                                                                                                                                                                     |
| **Properties**     | Properties → buildings → units, unit members (owner/tenant/occupant, one primary), soft delete with restore, keyset pagination                                                                                                                                                                                                                                                                                                                                                                         |
| **Assets**         | Per-property or per-unit equipment, retire vs delete, serial uniqueness per tenant, maintenance history (newest 20 requests per asset)                                                                                                                                                                                                                                                                                                                                                                 |
| **UI**             | Arabic-first (RTL) and English, light/dark, responsive shell, properties tree, unit detail, request queue + detail, auth screens                                                                                                                                                                                                                                                                                                                                                                       |
| **Requests**       | Raise a request with photos, code per tenant, category-suggested priority, filters in the URL, public/internal comments, activity timeline, edit before it settles, cancel with a reason, reopen inside 7 days                                                                                                                                                                                                                                                                                         |
| **Work orders**    | Several jobs per request, lead/helper assignment with availability warnings and an open-order cap, checklists that record who and when, work logs, optimistic locking, and a request status derived from its orders                                                                                                                                                                                                                                                                                    |
| **Service levels** | Versioned SLA policies (saving creates a new version and supersedes the old), absolute-UTC deadlines, pause while on hold, a badge on every list and detail, an overdue queue, and a worker scan that escalates through a bounded three-level ladder once per level                                                                                                                                                                                                                                    |
| **Technician**     | A “my work” queue grouped by what needs attention, start / waiting-for-parts / complete, a checklist with who ticked it and when, work logs in minutes, photo evidence, and the request status derived from its orders                                                                                                                                                                                                                                                                                 |
| **Board**          | Table/board switch on the request queue, pointer and keyboard drag between statuses, and an optimistic move that rolls back when the server refuses it                                                                                                                                                                                                                                                                                                                                                 |
| **Queue & email**  | BullMQ queues with an idempotent database claim committed in the same transaction as the work, a dead-letter queue, per-queue retry/backoff, SIGTERM drain, and a worker that renders bilingual (AR/EN) HTML + text email and delivers it through SMTP (Mailpit) or Resend, flagging hard bounces so nothing is sent again                                                                                                                                                                             |
| **Notifications**  | An inbox per member and a preference matrix per person: rows are written inside the mutation transaction (immediate), the email is batched per request after a configurable window, duplicates are impossible through a unique dedupe key, and turning off one channel leaves the other untouched                                                                                                                                                                                                      |
| **Realtime**       | One socket per tab authenticated with a one-time ticket, tenant/user/staff rooms, audience-filtered events (an internal note never reaches a resident), and TanStack Query invalidation on every event — with reconnect recovery instead of replay                                                                                                                                                                                                                                                     |
| **Reminders**      | A five-minute sweep nudges an assignee who has not acknowledged inside the priority window (30 min critical, 4 h high, 24 h otherwise), escalates to anyone holding `request.assign` after a second window, flags an in-progress order silent for a day, reminds the requester at day 3 and closes unconfirmed work at day 7 with a system timeline entry. Abandoned uploads expire after 24 h, soft-deleted metadata after 30 days, and a deleted organization is purged when its grace window closes |
| **API**            | REST under `/api/v1`, Zod-validated, OpenAPI 3.1 + Swagger UI generated from the same contracts                                                                                                                                                                                                                                                                                                                                                                                                        |

Not built yet, and not pretended otherwise: the dashboard and reports, CSV/PDF
exports, vendors, preventive maintenance, billing, the admin screens for roles and
members, and Playwright end-to-end tests. The plan for each is in
[`docs/planning/Plan.md`](docs/planning/Plan.md), phase by phase.

---

## Stack

**Frontend** React 19 · Vite · TypeScript · React Router · Tailwind v4 · Radix + shadcn-style primitives ·
TanStack Query · TanStack Table · Zustand · React Hook Form + Zod · i18next

**Backend** Node 22 (ESM) · Express 5 · TypeScript · Zod · Drizzle ORM + `pg` · PostgreSQL 17 ·
Redis (sessions, rate limits, queues) · BullMQ · nodemailer/Resend · Argon2 · Pino · zod-to-openapi +
Swagger UI

**Quality** Vitest · Supertest · Testcontainers · Testing Library · ESLint · Prettier · husky +
lint-staged + commitlint · GitHub Actions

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
│   ├── db/           Drizzle schema, migrations, withTenant(), test factories
│   ├── shared/       error catalogue, UUIDv7, permission catalog, pure domain logic
│   └── config/       shared TypeScript and ESLint presets
├── infrastructure/compose/   PostgreSQL, Redis, Mailpit
├── docs/planning/   the specification, edge-case rulings, plan, and project log
├── e2e/              Playwright (P12)
└── .github/workflows/
```

---

## Running it locally

Requires Node 22, pnpm 10, and Docker.

```bash
# 1. Infrastructure: PostgreSQL on 5433, Redis on 6379, Mailpit SMTP on 1025 (UI on 8025)
docker compose -f infrastructure/compose/docker-compose.yml up -d

# 2. Environment
cp .env.example .env          # then read it; the defaults are for local development only

# 3. Dependencies
pnpm install

# 4. Schema, roles and grants: needs APP_ROLE_PASSWORD in .env (generate one)
pnpm -C packages/db migrate

# 5. Database roles the app connects as (owner for DDL, app for runtime)
#    created by packages/db/src/database-roles.ts during the migrate step, with
#    the password from APP_ROLE_PASSWORD — there is no default, on purpose.

# 6. Run
pnpm -C apps/api build && node apps/api/dist/server.js         # API on :4000
pnpm -C apps/worker build && node apps/worker/dist/main.js     # queues + SLA scan
pnpm -C apps/web dev                                           # web on :5173
```

Open <http://localhost:5173>. The web dev server proxies `/api` to the API, which is what keeps the
session cookie first-party without a custom domain.

Emails (verification, password reset, invitations) are **queued** by the API and rendered and
delivered by the **worker**, so the worker must be running for a message to reach **Mailpit** at
<http://127.0.0.1:8025> — no external service is needed to complete registration. Both processes
read the same root `.env` in development.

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
[`docs/observability.md`](docs/observability.md). Demo credentials, both demo
organizations, and the expiring sandbox are in [`docs/demo.md`](docs/demo.md).

The database suites start a disposable PostgreSQL container (Testcontainers) and apply the **product's
own** migrations and bootstrap SQL, so a suite cannot pass against a schema nothing deploys.

---

## How tenancy works (the part worth reading)

1. The session is an opaque id in an `HttpOnly` cookie; the server resolves the caller and their
   **membership row** on every request. The tenant is never accepted from a body, query string, or
   header.
2. Service queries run inside `withTenant(tenantId, tx => …)`, which sets `app.current_tenant`
   **transaction-locally** (`set_config(..., true)`). A session-scoped setting would survive on a
   pooled connection and leak the previous tenant into the next request.
3. Every tenant table has row-level security `ENABLE`d **and** `FORCE`d, with one identical policy, so
   a query that forgets its `WHERE` still returns only the current tenant's rows.
4. Critical relationships use **composite foreign keys** on `(tenant_id, id)`, so a child row cannot
   reference a parent in another tenant even if the service layer has a bug.
5. The runtime role (`fixflow_app`) is `NOBYPASSRLS` and not the table owner; a test asserts it.

Tenant isolation is not asserted once, it is attacked: cross-tenant reads, writes, deletes, inserts,
composite-FK references, missing context, invalid context, and pooled-connection reuse each have their
own test.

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
