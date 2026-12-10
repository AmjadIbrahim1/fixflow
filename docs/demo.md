# Demo and sandbox

FixFlow's demo has two modes, and they answer different questions:

- **The demo tenant** (`nile-facilities`) — a fully populated workspace for a
  portfolio tour: five requests across every stage, work orders, a vendor quote,
  an invoice. Seeded by `pnpm db:seed`, fixed credentials, no expiry.
- **The sandbox** — one temporary tenant per visitor, created on request, gone
  after six hours (edge Q99). What a public demo URL hands to a stranger, because
  a shared tenant lasts until the first person deletes the request the tour points
  at.

---

## 1. Demo credentials

Every demo account uses the same password: **`FixFlow!Demo2026`**.

| Role         | Address              | What it shows                                           |
| ------------ | -------------------- | ------------------------------------------------------- |
| `org_admin`  | `admin@nile.demo`    | every permission: members, roles, settings, invoices    |
| `manager`    | `manager@nile.demo`  | the queue, assignment, work orders, vendors, reports    |
| `technician` | `tech@nile.demo`     | «مهامي»: assigned work orders and their checklist       |
| `technician` | `tech2@nile.demo`    | a second technician, for load and assignment            |
| `resident`   | `resident@nile.demo` | files requests, sees only their own                     |
| `employee`   | `employee@nile.demo` | staff-of-all-trades: opens requests on behalf of a unit |
| `vendor`     | `vendor@nile.demo`   | the vendor portal: engagements and quotes               |
| `employee`   | `pending@nile.demo`  | a join request waiting for approval                     |

A **second organization** (`maadi-gardens`, «حدائق المعادي») exists so tenant
isolation is demonstrable rather than claimed:

| Role        | Address                |
| ----------- | ---------------------- |
| `org_admin` | `admin@garden.demo`    |
| `resident`  | `resident@garden.demo` |

Its resident sees one request in a five-storey block; signing in there and then as
`admin@nile.demo` shows two workspaces that share nothing.

The seed refuses to run under `NODE_ENV=production` unless
`SEED_ALLOW_PRODUCTION=true`, because these passwords are published on purpose.

---

## 2. Sandbox mode

Turn it on with `DEMO_MODE=true`. That flag does five things:

1. **`POST /api/v1/demo/sandbox`** exists. It creates a tenant, returns its
   one-time login, and is rate-limited per address (3 per hour) by the same Redis
   limiter the login endpoint uses.
2. **Registration needs no inbox** (2026-12-06): `POST /api/v1/auth/register`
   creates the account **already verified** and queues no message, and the register
   screen shows a note saying so. Which screen the visitor gets is decided by the
   server's answer — `GET /api/v1/demo/status`, which exists only while this flag is
   on — so a non-demo deployment keeps the ordinary "check your inbox" flow. A demo
   cannot assume a deliverable mailbox: a test Resend key reaches its owner only
   until a domain is verified.
3. **Requests are quoted per tenant** (`SANDBOX_REQUEST_QUOTA`, default 25). The
   check runs inside the transaction that creates a request and answers
   `429 DEMO_QUOTA_EXCEEDED`.
4. **Error events are tagged `demo: 'true'`**, so a visitor's crash never looks
   like the real deployment's in Sentry.
5. **Outbound email follows `MAIL_DRIVER`, not this flag** (changed 2026-12-06).
   The two decisions used to be one, which meant a demo could not use a real
   provider even when its operator had verified a sending domain, and a deployment
   that wanted silence had to call itself a demo. A **public** demo should set
   `MAIL_DRIVER=none` (the worker accepts every message and sends nothing —
   `apps/worker/src/mail/suppressed.ts`); this one is configured `resend`, because
   the point is to exercise the real provider. A test key there delivers only to its
   owner's address and rejects the rest with `403`, which the worker logs as a
   permanent failure and does not retry.

Responses are `Cache-Control: no-store` — the body contains a password.

### Creating one

```sh
curl -sS -X POST https://<host>/api/v1/demo/sandbox -H 'content-type: application/json' -d '{}' | jq
```

```json
{
  "sandbox": {
    "tenantId": "018f…",
    "organizationName": "مساحة تجريبية",
    "organizationSlug": "sandbox-1a2b3c4d5e",
    "email": "visitor-1a2b3c4d5e@sandbox.demo",
    "password": "…",
    "expiresAt": "2026-12-06T06:00:00.000Z",
    "requestQuota": 25
  }
}
```

Sign in with that address and password through the normal `POST /api/v1/auth/login`.
The visitor is an `org_admin` of their own tenant, which is also attached to a unit
so filing a request works immediately.

### Expiry

Expiry is data, not a scheduler: the tenant's `organizations.settings.sandbox`
holds `expiresAt`. Each worker sweep (every five minutes) asks
`listExpiredSandboxOrganizationIds` — a `SELECT` the discovery role is allowed —
empties that tenant's stored objects, and deletes the rows through the same purge
the deletion grace window uses. Nothing asks a visitor to leave; the workspace
simply stops existing.

Why not `deleted_at` + grace? Because a soft-deleted tenant is _closed_: the tenant
resolver would answer `410 ORGANIZATION_DELETED` to the visitor we just invited.
The sandbox has to be usable until the moment it is gone.

### Turning the demo off

`DEMO_MODE=false` (the default) answers `404` for `/demo/sandbox` **and
`/demo/status`**, drops the request quota, and puts registration back on email
verification — the endpoint looks like one that was never implemented, which is the
right answer for a deployment that does not run a demo.

---

## 3. What is not in the demo

- No real payment gateway (see `docs/deployment/production-demo.md`).
- No inbox dependency: registration is inbox-free while `DEMO_MODE` is on. Outbound
  mail is a separate setting (`MAIL_DRIVER`); a public demo sets `none`.
- The sandbox seeds one property, one unit, and two categories — not the five-request
  tour. The tour is the demo tenant's job.

---

## 4. Verifying locally

```sh
pnpm -C packages/db test seed          # 14 tests: seed shape, idempotency, sandbox create/expiry/purge
pnpm -C apps/api test src/modules/demo # 9 tests: guards, 201 + no-store, login, quota per tenant
pnpm -C apps/worker test suppressed    # 2 tests: MAIL_DRIVER=none never calls a transport
pnpm db:seed                           # twice: identical counts, both organizations
```

A sandbox login can be checked by hand against a running API:

```sh
DEMO_MODE=true pnpm -C apps/api dev
curl -sS -X POST http://127.0.0.1:4000/api/v1/demo/sandbox -d '{}' -H 'content-type: application/json'
```

---

## 5. The production demo dataset — two tenants, 80 requests

The demo tenant above is a _tour_: five requests, enough to click through once. This
section describes the **production demo dataset**, a much larger fixture for showing
the product to a customer, an investor or a technical reviewer, seeded by a separate
command so the tour's expectations never move:

```sh
pnpm demo:seed      # create or repair both tenants
pnpm demo:summary   # what is actually stored, per tenant
pnpm demo:purge     # delete exactly these two tenants (needs --confirm)
```

### 5.1 The two tenants

| Tenant                    | Slug                        | What it is                           |
| ------------------------- | --------------------------- | ------------------------------------ |
| Acme Technology Solutions | `acme-technology-solutions` | an in-house facilities team, 4 sites |
| Horizon Creative Agency   | `horizon-creative-agency`   | a studio/agency, 4 sites             |

Each has **9 members**, **7 roles** (the six system roles plus a tenant-created
`Auditor (read-only)` role with `request.view_all` and `report.view`), 5 categories,
4 properties with buildings and units, **40 requests** across all eight statuses,
**29 work orders** with checklists and work logs, comments, real image attachments,
notifications and a full set of SLA clocks.

### 5.2 Accounts

One password for every account: **`FixFlow!Demo2026`** — the same demo-only value the
tenant above uses, hashed with argon2 by the product's own code. Neither seed will
create these under `NODE_ENV=production` unless you also set
`DEMO_SEED_ALLOW_PRODUCTION=true`, which is the point: a published password must be
impossible to seed by accident.

Acme Technology Solutions (`@acme.example.com`):

| Address                                                     | Role                  | What to look at                                                    |
| ----------------------------------------------------------- | --------------------- | ------------------------------------------------------------------ |
| `owner@acme.example.com`                                    | `org_admin`           | everything, including members, roles and settings                  |
| `pm@acme.example.com`                                       | `manager`             | the queue, assignment, SLA, vendors, reports                       |
| `lead.facilities@acme.example.com`                          | `technician`          | «مهامي»: 10 open work orders and their checklists                  |
| `lead.infrastructure@acme.example.com`                      | `technician`          | the second lead, for load and assignment                           |
| `employee1@acme.example.com` … `employee4@acme.example.com` | `employee`            | the people who raise requests                                      |
| `auditor@acme.example.com`                                  | `Auditor (read-only)` | reads every request and the reports, and cannot change any of them |

Horizon Creative Agency (`@horizon.example.com`) is the same shape:
`owner@`, `pm@`, `lead.studio@`, `lead.production@`, `employee1@`…`employee4@`,
`auditor@`.

**Every address uses `.example.com`,** the reserved domain. Mail to it can never
reach a real person, which is the other half of why the demo runs `MAIL_DRIVER=none`.

### 5.3 The brief's vocabulary, mapped onto what exists

The dataset was specified in the language of a project tracker — projects, tasks,
departments, an "in review" column. FixFlow has none of those entities, and adding
them would have been inventing a product rather than seeding one. What exists is
used instead, and the mapping is stated rather than implied:

| Brief            | FixFlow                                  | Note                                                                                                                    |
| ---------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Organization     | `organizations`                          | direct                                                                                                                  |
| Department       | —                                        | no table; not modelled, so not seeded                                                                                   |
| Project          | `properties` (+ buildings, units)        | has a name, code and address, but **no status, priority or progress column**; those are derived from the work inside it |
| Task             | `maintenance_requests`                   | the unit of work: title, description, requester, priority, status, timestamps                                           |
| Sub-task         | `work_orders` + `work_order_tasks`       | a request fans out into jobs, each with a checklist                                                                     |
| `backlog`/`todo` | request `pending`                        | filed, not yet dispatched                                                                                               |
| `in progress`    | request `in_progress`                    | direct                                                                                                                  |
| `in review`      | —                                        | not modelled; a finished job moves the request to `resolved`, which a manager or requester then confirms (`closed`)     |
| `blocked`        | request `waiting_parts`                  | the product's only "waiting on something external" state                                                                |
| `completed`      | request `closed`, work order `completed` | direct                                                                                                                  |
| Overdue          | SLA instance past its target             | computed by the SLA engine, not a status                                                                                |

Attachments are **images only** — `ALLOWED_UPLOAD_TYPES` is PNG/JPEG/WebP and the
server checks magic bytes, so a seeded "PDF brief" or "CSV report" would be a row the
API refuses to serve. The seed writes real PNGs through the configured storage driver
and only inserts the row after the object is written.

### 5.4 Determinism, idempotency and reset

- Every row has a **fixed id** derived from its tenant, kind and index, and every
  insert is `on conflict do nothing`. A second run adds nothing; a run that died
  halfway is repaired by the next one.
- Dates are measured from one anchor (now, or `DEMO_SEED_AT` for a reproducible
  graph), so the dataset looks current without changing shape between runs.
- `pnpm demo:purge` deletes only those two slugs, and **refuses** when a slug exists
  with any id other than the one the seed would have written.
- Reset is purge → seed. Nothing else in the database is read or written.

Verified by `packages/db/src/demo/demo.integration.test.ts` (6 cases): the graph is
complete, a second run changes no count, each tenant's rows are invisible inside the
other's RLS context, every attachment row has matching bytes in storage, the reminder
sweep finds work in both tenants, and the purge refuses a mismatched id.
