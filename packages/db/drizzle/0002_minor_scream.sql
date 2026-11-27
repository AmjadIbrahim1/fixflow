CREATE TABLE "permissions" (
	"key" text PRIMARY KEY NOT NULL,
	"description" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "permissions_key_format" CHECK ("permissions"."key" ~ '^[a-z_]+(\.[a-z_]+)+$')
);
--> statement-breakpoint
CREATE TABLE "member_roles" (
	"tenant_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"role_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "member_roles_pkey" PRIMARY KEY("member_id","role_id")
);
--> statement-breakpoint
CREATE TABLE "role_permissions" (
	"tenant_id" uuid NOT NULL,
	"role_id" uuid NOT NULL,
	"permission_key" text NOT NULL,
	"effect" text DEFAULT 'allow' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "role_permissions_pkey" PRIMARY KEY("role_id","permission_key"),
	CONSTRAINT "role_permissions_effect_check" CHECK ("role_permissions"."effect" in ('allow', 'deny'))
);
--> statement-breakpoint
CREATE TABLE "roles" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"is_system" boolean DEFAULT false NOT NULL,
	"system_key" text,
	"is_disabled" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "roles_tenant_name_unique" UNIQUE("tenant_id","name"),
	CONSTRAINT "roles_tenant_system_key_unique" UNIQUE("tenant_id","system_key"),
	CONSTRAINT "roles_tenant_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "roles_name_not_blank" CHECK (length(btrim("roles"."name")) between 1 and 60),
	CONSTRAINT "roles_system_key_consistency" CHECK (("roles"."is_system" and "roles"."system_key" is not null and "roles"."system_key" ~ '^[a-z_]+$')
          or (not "roles"."is_system" and "roles"."system_key" is null))
);
--> statement-breakpoint
ALTER TABLE "member_roles" ADD CONSTRAINT "member_roles_tenant_id_organizations_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_roles" ADD CONSTRAINT "member_roles_member_fk" FOREIGN KEY ("tenant_id","member_id") REFERENCES "public"."organization_members"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_roles" ADD CONSTRAINT "member_roles_role_fk" FOREIGN KEY ("tenant_id","role_id") REFERENCES "public"."roles"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_tenant_id_organizations_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_permission_key_permissions_key_fk" FOREIGN KEY ("permission_key") REFERENCES "public"."permissions"("key") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_role_fk" FOREIGN KEY ("tenant_id","role_id") REFERENCES "public"."roles"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roles" ADD CONSTRAINT "roles_tenant_id_organizations_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "permissions_key_prefix_idx" ON "permissions" USING btree ("key");--> statement-breakpoint
CREATE INDEX "member_roles_tenant_id_idx" ON "member_roles" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "member_roles_role_id_idx" ON "member_roles" USING btree ("role_id");--> statement-breakpoint
CREATE INDEX "role_permissions_tenant_id_idx" ON "role_permissions" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "roles_tenant_id_idx" ON "roles" USING btree ("tenant_id");--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Hand-written: the permission catalog.
--
-- drizzle-kit cannot generate data, and this data is schema-adjacent: every
-- row is a capability the code implements, and `role_permissions.permission_key`
-- is a foreign key into it. Seeding it here means "a role can be granted a
-- permission that no code checks" is impossible rather than merely unlikely.
--
-- `description` is developer-facing English. The admin UI shows its own Arabic
-- label keyed by the permission key, so a copy change never needs a migration.
-- ---------------------------------------------------------------------------
INSERT INTO "permissions" ("key", "description") VALUES
	('request.create', 'Create a request in their own tenant'),
	('request.create_on_behalf', 'Create a request naming another person as the requester'),
	('request.assign', 'Assign a request to a technician'),
	('request.close', 'Close a request, recording the resolution'),
	('request.cancel', 'Cancel a request'),
	('request.view_all', 'See every request in the tenant'),
	('request.view_own', 'See only requests they created or are assigned to'),
	('workorder.update_status', 'Move a work order through its statuses'),
	('workorder.log', 'Add notes, parts, and time to a work order'),
	('member.manage', 'Invite, suspend, and remove members'),
	('role.manage', 'Create roles and change which permissions they carry'),
	('property.manage', 'Create and edit properties and units'),
	('asset.manage', 'Create and edit the asset register'),
	('sla.manage', 'Define SLA policies and their targets'),
	('vendor.manage', 'Manage the external vendor list'),
	('quote.approve', 'Approve a quote submitted by a vendor'),
	('report.view', 'Open dashboards and export reports'),
	('invoice.manage', 'Issue invoices and record payments')
ON CONFLICT ("key") DO NOTHING;
