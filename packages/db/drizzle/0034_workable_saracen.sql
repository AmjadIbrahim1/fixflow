CREATE TABLE "preventive_runs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"schedule_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"work_order_id" uuid NOT NULL,
	"cycle_due_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "preventive_runs_cycle_unique" UNIQUE("tenant_id","schedule_id","cycle_due_at")
);
--> statement-breakpoint
CREATE TABLE "preventive_schedules" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"title" text NOT NULL,
	"description" text NOT NULL,
	"property_id" uuid NOT NULL,
	"unit_id" uuid,
	"asset_id" uuid,
	"category_id" uuid,
	"mode" text DEFAULT 'fixed_interval' NOT NULL,
	"interval_days" integer NOT NULL,
	"next_run_at" timestamp with time zone,
	"last_run_at" timestamp with time zone,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_by_member_id" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "preventive_schedules_tenant_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "preventive_schedules_title_not_blank" CHECK (length(btrim("preventive_schedules"."title")) between 1 and 140),
	CONSTRAINT "preventive_schedules_description_not_blank" CHECK (length(btrim("preventive_schedules"."description")) between 1 and 4000),
	CONSTRAINT "preventive_schedules_mode_check" CHECK ("preventive_schedules"."mode" in ('fixed_interval', 'from_completion')),
	CONSTRAINT "preventive_schedules_interval_range" CHECK ("preventive_schedules"."interval_days" between 1 and 365),
	CONSTRAINT "preventive_schedules_version_positive" CHECK ("preventive_schedules"."version" >= 1),
	CONSTRAINT "preventive_schedules_next_run_matches_mode" CHECK ("preventive_schedules"."mode" = 'from_completion' or "preventive_schedules"."next_run_at" is not null)
);
--> statement-breakpoint
ALTER TABLE "preventive_runs" ADD CONSTRAINT "preventive_runs_tenant_id_organizations_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "preventive_runs" ADD CONSTRAINT "preventive_runs_tenant_schedule_fk" FOREIGN KEY ("tenant_id","schedule_id") REFERENCES "public"."preventive_schedules"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "preventive_runs" ADD CONSTRAINT "preventive_runs_tenant_request_fk" FOREIGN KEY ("tenant_id","request_id") REFERENCES "public"."maintenance_requests"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "preventive_runs" ADD CONSTRAINT "preventive_runs_tenant_order_fk" FOREIGN KEY ("tenant_id","work_order_id") REFERENCES "public"."work_orders"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "preventive_schedules" ADD CONSTRAINT "preventive_schedules_tenant_id_organizations_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "preventive_schedules" ADD CONSTRAINT "preventive_schedules_tenant_property_fk" FOREIGN KEY ("tenant_id","property_id") REFERENCES "public"."properties"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "preventive_schedules" ADD CONSTRAINT "preventive_schedules_tenant_unit_fk" FOREIGN KEY ("tenant_id","unit_id") REFERENCES "public"."units"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "preventive_schedules" ADD CONSTRAINT "preventive_schedules_tenant_asset_fk" FOREIGN KEY ("tenant_id","asset_id") REFERENCES "public"."assets"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "preventive_schedules" ADD CONSTRAINT "preventive_schedules_tenant_category_fk" FOREIGN KEY ("tenant_id","category_id") REFERENCES "public"."maintenance_categories"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "preventive_schedules" ADD CONSTRAINT "preventive_schedules_tenant_author_fk" FOREIGN KEY ("tenant_id","created_by_member_id") REFERENCES "public"."organization_members"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "preventive_runs_tenant_schedule_created_idx" ON "preventive_runs" USING btree ("tenant_id","schedule_id","created_at");--> statement-breakpoint
CREATE INDEX "preventive_schedules_due_idx" ON "preventive_schedules" USING btree ("tenant_id","is_active","next_run_at");