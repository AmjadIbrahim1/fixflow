CREATE TABLE "slug_history" (
	"slug" text PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "slug_history_slug_format" CHECK ("slug_history"."slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$')
);
--> statement-breakpoint
ALTER TABLE "slug_history" ADD CONSTRAINT "slug_history_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "slug_history_organization_id_idx" ON "slug_history" USING btree ("organization_id");
--> statement-breakpoint
-- ---------------------------------------------------------------------------
-- Organization settings (P10-T3).
--
-- Two changes, in the same migration as the table because they ship together:
--
--  1. `organization.manage` joins the permission catalogue. It is what the
--     settings routes require, and it is separate from `role.manage` on purpose:
--     renaming or deleting the workspace is not the same authority as editing
--     its role matrix, and a tenant may delegate the second without the first.
--
--  2. Every existing `org_admin` role is granted it. A fresh tenant gets the
--     grant from `SYSTEM_ROLES` at creation time, but an organization created
--     before this migration would otherwise keep an administrator who cannot
--     open the new screen — the classic "shipped a permission, forgot the
--     backfill" bug.
--
-- The backfill has to read two tenant-owned tables with no tenant context, which
-- `FORCE ROW LEVEL SECURITY` makes impossible by design. The two `NO FORCE`
-- statements below are deliberately scoped to this transaction: the owner loses
-- its exemption again before the migration commits, and the RLS coverage test
-- asserts the flags are back on every tenant table afterwards.
-- ---------------------------------------------------------------------------
insert into "permissions" ("key", "description")
values ('organization.manage', 'Rename, re-slug, re-policy, and delete the organization')
on conflict ("key") do nothing;
--> statement-breakpoint
alter table "roles" no force row level security;
--> statement-breakpoint
alter table "role_permissions" no force row level security;
--> statement-breakpoint
insert into "role_permissions" ("tenant_id", "role_id", "permission_key", "effect")
select r."tenant_id", r."id", 'organization.manage', 'allow'
  from "roles" r
 where r."system_key" = 'org_admin'
on conflict ("role_id", "permission_key") do nothing;
--> statement-breakpoint
alter table "roles" force row level security;
--> statement-breakpoint
alter table "role_permissions" force row level security;
