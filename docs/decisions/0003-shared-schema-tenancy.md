# ADR 0003 — Multi-tenancy on a shared schema

- **Status:** accepted (2026-11-26)
- **Deciders:** the owner and the implementer
- **Related:** `docs/architecture/tenancy.md`, edge cases Q26/Q27/Q29, `docs/planning/Plan.md` §0.2 R1/R6/R19/R20

## Context

FixFlow serves many small property-management organizations. A tenant is one
organization; a user belongs to exactly one active organization in the MVP (rule
R1 is a service rule, not a database one). Tenants are small — tens of users,
hundreds of requests — and the product's promise is that tenant A cannot see
tenant B through any path: API, SQL, cache, socket, or job.

Three approaches were available: a database per tenant, a schema per tenant, or one
schema with a tenant column.

## Decision

**One schema, `tenant_id` on every tenant table, and row-level security that is
`ENABLE`d _and_ `FORCE`d**, with one identical policy on every table:

```sql
USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
WITH CHECK (same)
```

The tenant context is set **transaction-locally** by `withTenant()` —
`select set_config('app.current_tenant', $1, true)` — and never session-scoped,
because a session-scoped setting survives on a pooled connection and hands the
previous tenant's rows to the next request.

The runtime role is `NOSUPERUSER NOBYPASSRLS` and is not the table owner; a test
asserts it. `FORCE` matters because it applies to the owner too, so a data
migration cannot read across tenants by accident.

Two deliberate escapes exist, both narrow:

- **`app.current_user`** — a `FOR SELECT` policy on `organization_members`, used
  only to resolve _my_ memberships before any tenant context exists (R21).
- **`fixflow_discovery`** — `LOGIN BYPASSRLS` with `SELECT` on exactly
  `organizations`, `work_orders`, `work_order_assignments`, `maintenance_requests`,
  `sla_instances`, for the worker's cross-tenant scans (R15/P13-T4).

## Consequences

- One migration, one connection pool, one backup, one price point: the demo runs
  on a free-tier Postgres.
- Isolation is testable as a suite: cross-tenant reads, writes, deletes, inserts,
  composite-FK attempts, missing context, invalid context, and pooled-connection
  reuse each have a test against a real PostgreSQL.
- A bug in a query is a data-leak candidate until RLS catches it, so the policy is
  installed on **every** table a migration creates, not only the ones a screen
  reads today.
- Noisy neighbours share a database. Acceptable at this product's size; the
  upgrade path is a database per large tenant, and the tenant column means the
  query shapes do not change.

## Alternatives rejected

- **Database per tenant.** Provisioning, migrations across N databases, and a
  cross-tenant report become a distributed problem; the product's smallest
  customers pay for the largest one's isolation.
- **Schema per tenant.** Better than a database each, but a migration has to touch
  every schema, and a `search_path` mistake is a cross-tenant read.
