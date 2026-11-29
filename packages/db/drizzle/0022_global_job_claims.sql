-- ---------------------------------------------------------------------------
-- Global job claims for auth email (P8-T2).
--
-- Registration and password reset happen before a person belongs to an
-- organization, so those email jobs carry no tenant. Their claim rows have a
-- null tenant, which the tenant policy correctly hides from every tenant.
--
-- This second, permissive policy admits them only when there is *no* tenant
-- context at all. `withoutTenant()` sets `app.current_tenant` to an empty string
-- explicitly; a tenant transaction sets it to a uuid. That makes the global slot
-- unusable from inside a tenant, so a tenant cannot inject or read a claim that
-- belongs to another organization's mail.
-- ---------------------------------------------------------------------------

create policy "processed_jobs_global_claims" on "processed_jobs"
	for all
	using (
		"tenant_id" is null
		and coalesce(current_setting('app.current_tenant', true), '') = ''
	)
	with check (
		"tenant_id" is null
		and coalesce(current_setting('app.current_tenant', true), '') = ''
	);
