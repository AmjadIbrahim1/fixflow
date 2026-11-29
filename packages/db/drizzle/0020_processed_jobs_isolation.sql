-- ---------------------------------------------------------------------------
-- Tenant isolation for the job ledger (P8-T1).
--
-- Every queue job carries the tenant it acts for, and the claim row is written
-- inside the same transaction as the work, so the transaction's tenant is
-- already set when the insert runs. The policy therefore needs nothing special:
-- it is the same one every tenant table uses.
--
-- It matters more than usual here. A claim row is a *negative* fact — "this job
-- already ran" — and if one tenant could insert or read another tenant's claims,
-- it could suppress another organization's email or, conversely, learn the job
-- ids of work it does not own. The unique index keeps the (tenant, queue, job)
-- triple honest; the policy keeps the table invisible outside its tenant.
-- ---------------------------------------------------------------------------

alter table "processed_jobs" enable row level security;
alter table "processed_jobs" force row level security;
create policy "processed_jobs_tenant_isolation" on "processed_jobs"
	for all
	using ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid)
	with check ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid);
