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

| Area            | What exists                                                                                                                                                                                                         |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Accounts**    | Register → verify by email → sign in, password reset, email change confirmed from both sides, sessions stored in Redis with immediate revocation                                                                    |
| **Tenancy**     | Self-serve organization creation, public directory search, join request + approval, one active membership per user, roles with **deny-wins** permissions, per-request permission checks                             |
| **Isolation**   | `tenant_id` on every tenant table, `ENABLE` + `FORCE` row-level security, composite foreign keys, a runtime role that cannot bypass RLS, and a test suite that proves all of it on real PostgreSQL                  |
| **Properties**  | Properties → buildings → units, unit members (owner/tenant/occupant, one primary), soft delete with restore, keyset pagination                                                                                      |
| **Assets**      | Per-property or per-unit equipment, retire vs delete, serial uniqueness per tenant, maintenance-history slot (filled in P5)                                                                                         |
| **UI**          | Arabic-first (RTL) and English, light/dark, responsive shell, properties tree, unit detail, request queue + detail, auth screens                                                                                    |
| **Requests**    | Raise a request with photos, code per tenant, category-suggested priority, filters in the URL, public/internal comments, activity timeline, edit before it settles, cancel with a reason, reopen inside 7 days      |
| **Work orders** | Several jobs per request, lead/helper assignment with availability warnings and an open-order cap, checklists that record who and when, work logs, optimistic locking, and a request status derived from its orders |
| **API**         | REST under `/api/v1`, Zod-validated, OpenAPI 3.1 + Swagger UI generated from the same contracts                                                                                                                     |

Not built yet, and not pretended otherwise: the technician workspace and Kanban UI, the SLA engine,
background jobs, realtime, notifications, dashboard, reports, vendors, preventive maintenance, billing.
The plan for each is in `../Plan.md`, phase by phase.

---

## Stack

**Frontend** React 19 · Vite · TypeScript · React Router · Tailwind v4 · Radix + shadcn-style primitives ·
TanStack Query · TanStack Table · Zustand · React Hook Form + Zod · i18next

**Backend** Node 22 (ESM) · Express 5 · TypeScript · Zod · Drizzle ORM + `pg` · PostgreSQL 17 ·
Redis (sessions, rate limits) · Argon2 · Pino · zod-to-openapi + Swagger UI

**Quality** Vitest · Supertest · Testcontainers · Testing Library · ESLint · Prettier · husky +
lint-staged + commitlint · GitHub Actions

---

## Repository layout

```text
fixflow/
├── apps/
│   ├── api/          Express 5 HTTP API
│   ├── web/          React + Vite frontend
│   └── worker/       background jobs (skeleton until P8)
├── packages/
│   ├── contracts/    Zod schemas shared by the API and the client
│   ├── db/           Drizzle schema, migrations, withTenant(), test factories
│   ├── shared/       error catalogue, UUIDv7, permission catalog, pure domain logic
│   └── config/       shared TypeScript and ESLint presets
├── infrastructure/compose/   PostgreSQL, Redis, Mailpit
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

# 4. Schema: bootstrap roles + uuidv7(), then every migration
pnpm -C packages/db migrate

# 5. Database roles the app connects as (owner for DDL, app for runtime)
#    created by packages/db/sql/000_roles.sql during the migrate step

# 6. Run
pnpm -C apps/api build && node apps/api/dist/server.js   # API on :4000
pnpm -C apps/web dev                                     # web on :5173
```

Open <http://localhost:5173>. The web dev server proxies `/api` to the API, which is what keeps the
session cookie first-party without a custom domain.

Emails (verification, password reset, invitations) are delivered to **Mailpit** at
<http://127.0.0.1:8025> — no external service is needed to complete registration.

API documentation: <http://127.0.0.1:4000/api/v1/docs> (document JSON at `/api/v1/openapi.json`).

---

## Checks

Every one of these runs in CI and passes on `master`:

```bash
pnpm -r typecheck      # six packages
pnpm -r lint           # eslint, zero warnings allowed
pnpm -r test           # 589 tests: 52 shared · 111 db · 317 api · 109 web
pnpm -r build          # contracts, db, shared, api, worker, vite build
pnpm prettier --check "**/*.{ts,tsx,js,mjs,json,md,yml,yaml,css}"
```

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
