-- ---------------------------------------------------------------------------
-- Tenant isolation for vendors, their assignments, and their quotes (P10-T4).
--
-- Three tables, one policy each, identical to every other tenant table:
-- `ENABLE` + `FORCE`, keyed on the transaction-local `app.current_tenant`.
--
-- A vendor row names a firm the tenant hires and possibly the account that signs
-- in for it; a quote names the price that firm offered. None of it is readable
-- outside the organization, and `FORCE` matters here because the owner
-- connection would otherwise read every tenant's price list.
-- ---------------------------------------------------------------------------

alter table "vendors" enable row level security;
alter table "vendors" force row level security;
create policy "vendors_tenant_isolation" on "vendors"
	for all
	using ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid)
	with check ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint

alter table "work_order_vendor_assignments" enable row level security;
alter table "work_order_vendor_assignments" force row level security;
create policy "work_order_vendor_assignments_tenant_isolation" on "work_order_vendor_assignments"
	for all
	using ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid)
	with check ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint

alter table "vendor_quotes" enable row level security;
alter table "vendor_quotes" force row level security;
create policy "vendor_quotes_tenant_isolation" on "vendor_quotes"
	for all
	using ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid)
	with check ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid);
