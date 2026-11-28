-- ---------------------------------------------------------------------------
-- Categories: tenant isolation, and the permission that manages them (P5-T1).
--
-- The policy is the same predicate as every other tenant table; it is written out
-- rather than generated because a policy nobody can read is a policy nobody
-- reviews.
--
-- `category.manage` joins the global permission catalogue. It is a *catalog* row,
-- not a grant: the catalog is shared by every tenant, while grants live in
-- `role_permissions` per tenant. Adding it here means a new organization's
-- `org_admin` receives it (its grants are derived from the catalog at creation),
-- and existing tenants can grant it through the role editor when P10 lands.
-- `ON CONFLICT DO NOTHING` keeps a re-run harmless.
-- ---------------------------------------------------------------------------

alter table "maintenance_categories" enable row level security;
alter table "maintenance_categories" force row level security;
create policy "maintenance_categories_tenant_isolation" on "maintenance_categories"
	for all
	using ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid)
	with check ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid);

insert into "permissions" ("key", "description") values
	('category.manage', 'Create, reorder, disable, and re-parent maintenance categories')
on conflict ("key") do nothing;
