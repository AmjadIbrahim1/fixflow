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

Turn it on with `DEMO_MODE=true`. That flag does four things:

1. **`POST /api/v1/demo/sandbox`** exists. It creates a tenant, returns its
   one-time login, and is rate-limited per address (3 per hour) by the same Redis
   limiter the login endpoint uses.
2. **Outbound email is suppressed**: the API's queued-email adapter becomes a
   no-op, and the worker's driver accepts every message and sends nothing
   (`apps/worker/src/mail/suppressed.ts`). A demo can never mail a stranger from a
   real provider.
3. **Requests are quoted per tenant** (`SANDBOX_REQUEST_QUOTA`, default 25). The
   check runs inside the transaction that creates a request and answers
   `429 DEMO_QUOTA_EXCEEDED`.
4. **Error events are tagged `demo: 'true'`**, so a visitor's crash never looks
   like the real deployment's in Sentry.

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

`DEMO_MODE=false` (the default) answers `404` for `/demo/sandbox`, drops the
request quota, and leaves the email driver untouched — the endpoint looks like one
that was never implemented, which is the right answer for a deployment that does
not run a demo.

---

## 3. What is not in the demo

- No real payment gateway (see `docs/deployment/production-demo.md`).
- No outbound mail in demo mode, by design.
- The sandbox seeds one property, one unit, and two categories — not the five-request
  tour. The tour is the demo tenant's job.

---

## 4. Verifying locally

```sh
pnpm -C packages/db test seed          # 14 tests: seed shape, idempotency, sandbox create/expiry/purge
pnpm -C apps/api test src/modules/demo # 9 tests: guards, 201 + no-store, login, quota per tenant
pnpm -C apps/worker test suppressed    # 2 tests: demo mode never calls a transport
pnpm db:seed                           # twice: identical counts, both organizations
```

A sandbox login can be checked by hand against a running API:

```sh
DEMO_MODE=true pnpm -C apps/api dev
curl -sS -X POST http://127.0.0.1:4000/api/v1/demo/sandbox -d '{}' -H 'content-type: application/json'
```
