# How tenancy works

This is the part of the product worth reading before the rest. Every claim here is
enforced by something that runs, and most of it is attacked by a test.

## The shape

- A **tenant** is an `organizations` row. Its id is the value every policy compares.
- A **user** is global (`users`): one identity, one password, one locale.
- A **membership** (`organization_members`) connects them, with a status of
  `pending`, `active`, or `suspended`. In the MVP a user has **one active
  membership**; the schema allows more (rule R1 lives in the service, not a
  unique index, so the next milestone is not a migration).
- A **session** is a Redis key. It stores the user id and the _active_ tenant id;
  nothing about the session is accepted from the browser except its opaque value.

```
cookie: ff_session=<opaque>
   → Redis: session:{id} = { user_id, tenant_id, membership_id, expires_at }
       → tenant resolution: organization_members row, status must be active
           → withTenant(tenant_id) → PostgreSQL policy app.current_tenant
```

## The four mechanisms

### 1. The tenant comes from the session, never from the request

There is no `tenantId` in a body, a query string, or a header. Zod schemas are
`.strict()`, and a caller that sends `tenant_id`/`tenantId` is refused with
`400 TENANT_IN_BODY` by a middleware that runs **before** any route — a field that
is ignored is a field a client will one day rely on.

The organization id in a path (`/organizations/:id/...`) is _checked against_ the
session, not trusted: the guard loads the session's membership and refuses a
mismatch with `403 TENANT_MISMATCH` (a `404` for a resource never follows an id the
caller does not hold).

### 2. The predicate lives in the database

Every tenant table carries `tenant_id`, and every one has:

```sql
ALTER TABLE … ENABLE ROW LEVEL SECURITY;
ALTER TABLE … FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON …
  USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);
```

`withTenant(tenantId, fn)` sets that value **transaction-locally**
(`set_config(..., true)`) and hands `fn` a transaction-scoped handle. A
session-scoped setting would survive on a pooled connection and give the next
request the previous tenant's rows; there is a test for exactly that.

No context means the comparison is `tenant_id = NULL`, which matches nothing: a
forgotten `set_config` returns zero rows rather than everything.

`FORCE` extends the policy to the table owner, so a script that runs as
`fixflow_owner` cannot read across tenants either. The cost is real and
documented: a data migration must set the tenant per row.

### 3. Composite foreign keys make a cross-tenant reference impossible

Seven critical relations use the pattern:

```sql
-- parent
UNIQUE (tenant_id, id)
-- child
FOREIGN KEY (tenant_id, request_id) REFERENCES maintenance_requests (tenant_id, id)
```

A work order whose `tenant_id` is A cannot point at a request whose `tenant_id` is
B — the database rejects the pair, whatever the service computed.

### 4. The runtime role cannot bypass the policy

The API and worker connect as `fixflow_app` (`NOSUPERUSER NOBYPASSRLS`, not the
owner, granted DML only). A test reads `pg_roles` and asserts it. The bootstrap SQL
creates `fixflow_owner` for migrations and `fixflow_readonly` for reports.

Two narrow escapes, both deliberate and both documented:

| Escape                                              | What it may do                                                                                                                   | Why it exists                                                                                                                                             |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app.current_user` policy on `organization_members` | `SELECT` the caller's **own** rows before any tenant exists                                                                      | The tenant resolver has to answer "which organizations am I in?" before it can set a tenant                                                               |
| `fixflow_discovery` role                            | `LOGIN BYPASSRLS`, `SELECT` on `organizations`, `work_orders`, `work_order_assignments`, `maintenance_requests`, `sla_instances` | The worker's SLA and reminder scans are cross-tenant by nature; a `SELECT`-only, five-table grant is a smaller surface than making the worker a superuser |

## What the tests attack

The isolation suite is not a happy path; each bullet is a test on real PostgreSQL:

- reading, writing, updating, and deleting another tenant's row;
- inserting a row with another tenant's `tenant_id` (`WITH CHECK` refuses it);
- referencing another tenant's parent through a composite FK;
- running a query with **no** tenant context (zero rows, never everything);
- running one with an **invalid** context (a malformed uuid is a zero-row match);
- reusing a pooled connection across two tenants (the setting must not persist);
- resolving a membership through `app.current_user` and getting only one's own.

## The consequences, stated plainly

- Cost: every query needs a transaction wrapper, and a migration needs care. That
  is the price of a guarantee instead of a convention.
- Scale: tenants share a database. Fine at this product's size; the schema shape
  does not change if a large tenant later gets its own database.
- Debugging: a policy that hides rows looks like an empty table. `withTenant` is
  therefore used by every read path, and the test suite keeps a case that asserts
  the difference between "no rows" and "no context".
