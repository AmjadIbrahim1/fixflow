-- ---------------------------------------------------------------------------
-- Tenant isolation for work orders (P6-T1).
--
-- Four tables, one identical policy each: the orders themselves, their assignments,
-- their checklist, and their work logs. `ENABLE` + `FORCE`, keyed on the
-- transaction-local `app.current_tenant`, exactly like every other tenant table.
--
-- A work order names a resident's flat and the people working inside it; none of it
-- is readable outside the organization.
-- ---------------------------------------------------------------------------

alter table "work_orders" enable row level security;
alter table "work_orders" force row level security;
create policy "work_orders_tenant_isolation" on "work_orders"
	for all
	using ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid)
	with check ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint

alter table "work_order_assignments" enable row level security;
alter table "work_order_assignments" force row level security;
create policy "work_order_assignments_tenant_isolation" on "work_order_assignments"
	for all
	using ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid)
	with check ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint

alter table "work_order_tasks" enable row level security;
alter table "work_order_tasks" force row level security;
create policy "work_order_tasks_tenant_isolation" on "work_order_tasks"
	for all
	using ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid)
	with check ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint

alter table "work_logs" enable row level security;
alter table "work_logs" force row level security;
create policy "work_logs_tenant_isolation" on "work_logs"
	for all
	using ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid)
	with check ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid);
