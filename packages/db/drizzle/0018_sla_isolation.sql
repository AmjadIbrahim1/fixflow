-- ---------------------------------------------------------------------------
-- Tenant isolation for the SLA engine (P7-T1).
--
-- Three tables, the same policy as every other tenant table: policies, the clocks
-- running against requests, and the escalation records.
--
-- An SLA policy says how fast one organization answers its residents, and an
-- instance carries the timing of a specific flat's broken boiler. Neither is
-- readable outside the tenant that owns it — the `sla_instances_open_due_idx`
-- partial index matters here too, because the scanner reads this table every
-- minute and must never see another tenant's rows through a missing policy.
-- ---------------------------------------------------------------------------

alter table "sla_policies" enable row level security;
alter table "sla_policies" force row level security;
create policy "sla_policies_tenant_isolation" on "sla_policies"
	for all
	using ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid)
	with check ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint

alter table "sla_instances" enable row level security;
alter table "sla_instances" force row level security;
create policy "sla_instances_tenant_isolation" on "sla_instances"
	for all
	using ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid)
	with check ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint

alter table "sla_escalations" enable row level security;
alter table "sla_escalations" force row level security;
create policy "sla_escalations_tenant_isolation" on "sla_escalations"
	for all
	using ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid)
	with check ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid);
