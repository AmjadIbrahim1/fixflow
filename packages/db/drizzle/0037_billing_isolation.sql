-- ---------------------------------------------------------------------------
-- Billing: tenant isolation for invoices, invoice lines, and payments (P11-T1)
--
-- Every row names the tenant that owns it, and every policy is the same text the
-- other tenant tables use: `tenant_id = nullif(current_setting(
-- 'app.current_tenant', true), '')::uuid`, with `WITH CHECK` so a write cannot
-- use another tenant's id. Missing context therefore returns zero rows and
-- rejects writes rather than falling back to "all rows".
--
-- `FORCE` matters more here than anywhere else in the schema: an invoice carries
-- prices, a customer's job, and the amounts received. The runtime role is already
-- `NOBYPASSRLS`, and forcing the policy applies it to the table owner too, so a
-- mistaken migration or a reporting script cannot read across organizations.
--
-- The composite foreign keys in the DDL tie each line and payment to an invoice
-- *in the same tenant*; a policy alone would still allow a row to point at an id
-- it cannot see. RLS and the composite FK are the two independent walls R6 and
-- P3 established.
-- ---------------------------------------------------------------------------

alter table "invoices" enable row level security;
--> statement-breakpoint
alter table "invoices" force row level security;
--> statement-breakpoint
create policy "invoices_tenant_isolation" on "invoices"
	for all
	using ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid)
	with check ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint

alter table "invoice_lines" enable row level security;
--> statement-breakpoint
alter table "invoice_lines" force row level security;
--> statement-breakpoint
create policy "invoice_lines_tenant_isolation" on "invoice_lines"
	for all
	using ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid)
	with check ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint

alter table "payments" enable row level security;
--> statement-breakpoint
alter table "payments" force row level security;
--> statement-breakpoint
create policy "payments_tenant_isolation" on "payments"
	for all
	using ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid)
	with check ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid);
