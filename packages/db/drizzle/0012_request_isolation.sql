-- ---------------------------------------------------------------------------
-- Tenant isolation for the request domain (P5-T2).
--
-- Six tables, one identical policy each: requests, their timeline, comments,
-- attachments, related-request links, and the per-tenant code counter. As with
-- every other tenant table the policy is `ENABLE` + `FORCE`, keyed on the
-- transaction-local `app.current_tenant`.
--
-- Nothing here is world-readable. A request names a resident's flat and describes
-- what is broken inside it; the counter reveals how many requests a tenant has
-- ever had. Neither belongs to anybody outside the organization.
-- ---------------------------------------------------------------------------

alter table "request_counters" enable row level security;
alter table "request_counters" force row level security;
create policy "request_counters_tenant_isolation" on "request_counters"
	for all
	using ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid)
	with check ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint

alter table "maintenance_requests" enable row level security;
alter table "maintenance_requests" force row level security;
create policy "maintenance_requests_tenant_isolation" on "maintenance_requests"
	for all
	using ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid)
	with check ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint

alter table "activity_events" enable row level security;
alter table "activity_events" force row level security;
create policy "activity_events_tenant_isolation" on "activity_events"
	for all
	using ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid)
	with check ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint

alter table "request_comments" enable row level security;
alter table "request_comments" force row level security;
create policy "request_comments_tenant_isolation" on "request_comments"
	for all
	using ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid)
	with check ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint

alter table "request_attachments" enable row level security;
alter table "request_attachments" force row level security;
create policy "request_attachments_tenant_isolation" on "request_attachments"
	for all
	using ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid)
	with check ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint

alter table "related_requests" enable row level security;
alter table "related_requests" force row level security;
create policy "related_requests_tenant_isolation" on "related_requests"
	for all
	using ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid)
	with check ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid);
