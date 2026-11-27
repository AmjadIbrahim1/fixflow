-- ---------------------------------------------------------------------------
-- Tenant isolation (P3-T3).
--
-- Every tenant-owned table carries a `tenant_id`, and this policy is the only
-- thing that decides which rows a request can see. Isolation therefore does not
-- depend on a service remembering a WHERE clause: a query with no predicate at
-- all still returns only the current tenant's rows.
--
-- The tenant comes from `app.current_tenant`, a transaction-scoped setting that
-- `withTenant()` writes with `set_config(name, value, true)`. Transaction scope
-- is what makes a pooled connection safe: the setting cannot survive into the
-- next request that borrows the same connection.
--
-- `nullif(current_setting('app.current_tenant', true), '')` does two jobs:
--   * the `true` argument makes a missing setting return NULL instead of
--     raising, and
--   * `nullif` turns the empty string left behind by `withoutTenant()` into
--     NULL too.
-- Either way the predicate evaluates to NULL — not true — so reads return no
-- rows and writes fail their WITH CHECK. There is no state in which "no tenant
-- configured" means "all tenants".
--
-- FORCE, not just ENABLE: it also applies to the table owner, so a future query
-- that accidentally runs as `fixflow_owner` cannot quietly read across tenants.
-- The cost is that a data migration touching tenant tables must set the tenant
-- for each one; that is the intended trade.
--
-- `users` and `permissions` are deliberately excluded. `users` is a global
-- identity (the same person may belong to another tenant tomorrow) and
-- `permissions` is a code-level catalog identical for everyone. `organizations`
-- is tenant-scoped, but by its own primary key rather than by a `tenant_id`
-- column, so it gets its own predicate.
-- ---------------------------------------------------------------------------

alter table "organization_members" enable row level security;
alter table "organization_members" force row level security;
create policy "organization_members_tenant_isolation" on "organization_members"
	for all
	using ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid)
	with check ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint

alter table "roles" enable row level security;
alter table "roles" force row level security;
create policy "roles_tenant_isolation" on "roles"
	for all
	using ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid)
	with check ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint

alter table "role_permissions" enable row level security;
alter table "role_permissions" force row level security;
create policy "role_permissions_tenant_isolation" on "role_permissions"
	for all
	using ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid)
	with check ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint

alter table "member_roles" enable row level security;
alter table "member_roles" force row level security;
create policy "member_roles_tenant_isolation" on "member_roles"
	for all
	using ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid)
	with check ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint

alter table "organizations" enable row level security;
alter table "organizations" force row level security;
create policy "organizations_tenant_isolation" on "organizations"
	for all
	using ("id" = nullif(current_setting('app.current_tenant', true), '')::uuid)
	with check ("id" = nullif(current_setting('app.current_tenant', true), '')::uuid);
