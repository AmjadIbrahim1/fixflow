-- ---------------------------------------------------------------------------
-- Tenant isolation for in-app notifications (P8-T3).
--
-- One of the two tables added by 0023 is tenant-owned and needs this policy;
-- `notification_preferences` is deliberately global (a preference is a property
-- of the person, not of a membership — edge Q73) and is protected by the service
-- filtering every query on the session user instead.
--
-- The policy is the standard one: ENABLE + FORCE, and a predicate reading
-- `app.current_tenant`. FORCE matters here as much as anywhere — the table owner
-- is what a migration or an ad-hoc query connects as, and without FORCE a single
-- careless `select` from the owner role would return every tenant's inbox.
-- ---------------------------------------------------------------------------

alter table "notifications" enable row level security;
alter table "notifications" force row level security;

create policy "notifications_tenant_isolation" on "notifications"
	for all
	using ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid)
	with check ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid);
