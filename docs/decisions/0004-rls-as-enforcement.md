# ADR 0004 — Row-level security as the enforcement point, and a test that attacks it

- **Status:** accepted (2026-11-27)
- **Deciders:** the owner and the implementer
- **Related:** `packages/db/src/tenant.ts`, `packages/db/sql/`, `docs/architecture/tenancy.md`

## Context

A tenant column in every table is a convention; a convention is only as good as the
next query. The product's central claim — "tenant A cannot reach tenant B" — is
the kind of claim a customer asks you to prove after an incident, not before.

Where should the predicate live? In the service (one `where tenant_id = …` per
query), in a repository layer, or in the database?

## Decision

**The database enforces it, and the application is written as if it still might
not.**

1. Every tenant table: `ENABLE` + `FORCE ROW LEVEL SECURITY`, one policy keyed on
   `app.current_tenant`, matching `WITH CHECK`.
2. `withTenant(tenantId, fn)` opens a transaction, sets the setting
   **transaction-locally**, and runs `fn` against the tx-scoped handle. No service
   receives a tenant id without a transaction around it.
3. Critical relations use **composite foreign keys** — `UNIQUE (tenant_id, id)` on
   the parent plus `FK (tenant_id, parent_id)` — so a child row physically cannot
   reference another tenant's parent (7 relations, R6).
4. The runtime role cannot bypass RLS, and an automated test reads
   `pg_roles.rolbypassrls` to prove it.
5. The test suite **attacks** the isolation: cross-tenant reads, writes, deletes,
   inserts, composite-FK references, missing context, invalid context, and a
   pooled connection reuse case. A failure here is a release blocker.

## Consequences

- A new query that forgets its predicate returns nothing instead of somebody
  else's data — the safe direction to fail.
- A forgotten `set_config`, or one issued outside a transaction, is defended by the
  policy rather than by a code review.
- `FORCE` means data migrations must set the tenant per row; this is stated in the
  migration guide rather than discovered during a deploy.
- The worker's genuinely cross-tenant scans need the `fixflow_discovery` role,
  which is why that role is a documented, `SELECT`-only, five-table privilege
  instead of a bypass toggle.

## Alternatives rejected

- **Application-only predicates.** Stated as a rule in this repository's own audit;
  one omission is a leak, and no test can enumerate every future query.
- **A repository layer that always adds the predicate.** Reduces the chance of a
  mistake, does not survive a raw `sql\`\`` fragment, and hides the tenant from the
  code that has to reason about it.
