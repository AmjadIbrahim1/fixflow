-- ---------------------------------------------------------------------------
-- Preventive maintenance: isolation, its permission, and one new notification
-- type (P10-T5).
--
-- Three changes ship together because the feature needs all three on the first
-- run of the worker:
--
--  1. `preventive_schedules` and `preventive_runs` get the standard tenant
--     policy (`ENABLE` + `FORCE`). A schedule names a property, a unit, an asset
--     and a category — a map of the building — and a run points at a request.
--  2. `preventive.manage` joins the permission catalogue, and every existing
--     `org_admin` and `manager` is granted it. A fresh tenant gets the grant from
--     `SYSTEM_ROLES`; without the backfill an organization created before today
--     would have an administrator who cannot open the new screen.
--  3. `notifications.type` gains `preventive_blocked` (edge Q87: the schedule
--     came due while its previous job was still open). The CHECK is a closed
--     list on purpose — a typo must not become a row — so adding a type means
--     replacing the constraint, which is why it is here rather than in a later
--     migration.
--
-- The backfill reads two tenant-owned tables with no tenant context, which
-- `FORCE ROW LEVEL SECURITY` makes impossible by design. The two `NO FORCE`
-- statements are scoped to this transaction; the owner loses the exemption again
-- before it commits, and the RLS coverage test asserts the flags are back.
-- ---------------------------------------------------------------------------

alter table "preventive_schedules" enable row level security;
alter table "preventive_schedules" force row level security;
create policy "preventive_schedules_tenant_isolation" on "preventive_schedules"
	for all
	using ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid)
	with check ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint

alter table "preventive_runs" enable row level security;
alter table "preventive_runs" force row level security;
create policy "preventive_runs_tenant_isolation" on "preventive_runs"
	for all
	using ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid)
	with check ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint

insert into "permissions" ("key", "description")
values ('preventive.manage', 'Create, reschedule, pause, and delete preventive maintenance schedules')
on conflict ("key") do nothing;
--> statement-breakpoint

alter table "roles" no force row level security;
--> statement-breakpoint
alter table "role_permissions" no force row level security;
--> statement-breakpoint
insert into "role_permissions" ("tenant_id", "role_id", "permission_key", "effect")
select r."tenant_id", r."id", 'preventive.manage', 'allow'
  from "roles" r
 where r."system_key" in ('org_admin', 'manager')
on conflict ("role_id", "permission_key") do nothing;
--> statement-breakpoint
alter table "roles" force row level security;
--> statement-breakpoint
alter table "role_permissions" force row level security;
--> statement-breakpoint

alter table "notifications" drop constraint "notifications_type_known";
--> statement-breakpoint
alter table "notifications" add constraint "notifications_type_known"
	check ("type" in (
		'request_created',
		'request_status_changed',
		'request_comment',
		'work_order_assigned',
		'work_order_status_changed',
		'work_order_reminder',
		'request_resolution_reminder',
		'sla_breached',
		'preventive_blocked'
	));
