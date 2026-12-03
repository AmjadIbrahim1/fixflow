-- ---------------------------------------------------------------------------
-- Vendor permissions for the manager role (P10-T4).
--
-- `vendor.manage` and `quote.approve` have been in the catalogue since P3 (they
-- were shipped with the role model), but no shipped role granted either: the
-- vendor module did not exist yet, and a grant with no code behind it is a UI
-- lie. Now it does, and edgeCases Q89 says the manager approves the price.
--
-- New tenants get both grants from `SYSTEM_ROLES` at creation. This migration
-- backfills the tenants that already exist — otherwise an organization created
-- before today keeps a manager who cannot open the vendor screen or approve the
-- quote that arrives on it.
--
-- The backfill reads two tenant-owned tables with no tenant context, which
-- `FORCE ROW LEVEL SECURITY` makes impossible by design. The two `NO FORCE`
-- statements are scoped to this transaction; the owner loses the exemption again
-- before it commits, and the RLS coverage test asserts the flags are back.
-- ---------------------------------------------------------------------------

alter table "roles" no force row level security;
--> statement-breakpoint
alter table "role_permissions" no force row level security;
--> statement-breakpoint
insert into "role_permissions" ("tenant_id", "role_id", "permission_key", "effect")
select r."tenant_id", r."id", p."key", 'allow'
  from "roles" r
  join "permissions" p on p."key" in ('vendor.manage', 'quote.approve')
 where r."system_key" = 'manager'
on conflict ("role_id", "permission_key") do nothing;
--> statement-breakpoint
alter table "roles" force row level security;
--> statement-breakpoint
alter table "role_permissions" force row level security;
