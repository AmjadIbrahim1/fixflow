CREATE TABLE "work_logs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"work_order_id" uuid NOT NULL,
	"author_member_id" uuid NOT NULL,
	"minutes" integer NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_logs_minutes_range" CHECK ("work_logs"."minutes" between 1 and 1440)
);
--> statement-breakpoint
CREATE TABLE "work_order_assignments" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"work_order_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"role" text DEFAULT 'lead' NOT NULL,
	"assigned_at" timestamp with time zone DEFAULT now() NOT NULL,
	"responded_at" timestamp with time zone,
	"unassigned_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_order_assignments_role_check" CHECK ("work_order_assignments"."role" in ('lead', 'helper'))
);
--> statement-breakpoint
CREATE TABLE "work_order_tasks" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"work_order_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"label" text NOT NULL,
	"done" boolean DEFAULT false NOT NULL,
	"done_by_member_id" uuid,
	"done_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_order_tasks_tenant_order_position_unique" UNIQUE("tenant_id","work_order_id","position"),
	CONSTRAINT "work_order_tasks_label_not_blank" CHECK (length(btrim("work_order_tasks"."label")) between 1 and 200),
	CONSTRAINT "work_order_tasks_position_non_negative" CHECK ("work_order_tasks"."position" >= 0),
	CONSTRAINT "work_order_tasks_done_needs_actor" CHECK ("work_order_tasks"."done" = false or ("work_order_tasks"."done_by_member_id" is not null and "work_order_tasks"."done_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "work_orders" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"title" text NOT NULL,
	"status" text DEFAULT 'assigned' NOT NULL,
	"scheduled_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_orders_tenant_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "work_orders_status_check" CHECK ("work_orders"."status" in ('assigned', 'in_progress', 'waiting_parts', 'completed', 'cancelled')),
	CONSTRAINT "work_orders_title_not_blank" CHECK (length(btrim("work_orders"."title")) between 1 and 140),
	CONSTRAINT "work_orders_version_positive" CHECK ("work_orders"."version" >= 1),
	CONSTRAINT "work_orders_completed_needs_timestamp" CHECK ("work_orders"."status" <> 'completed' or "work_orders"."completed_at" is not null)
);
--> statement-breakpoint
ALTER TABLE "work_logs" ADD CONSTRAINT "work_logs_tenant_id_organizations_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_logs" ADD CONSTRAINT "work_logs_tenant_order_fk" FOREIGN KEY ("tenant_id","work_order_id") REFERENCES "public"."work_orders"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_logs" ADD CONSTRAINT "work_logs_tenant_author_fk" FOREIGN KEY ("tenant_id","author_member_id") REFERENCES "public"."organization_members"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_order_assignments" ADD CONSTRAINT "work_order_assignments_tenant_id_organizations_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_order_assignments" ADD CONSTRAINT "work_order_assignments_tenant_order_fk" FOREIGN KEY ("tenant_id","work_order_id") REFERENCES "public"."work_orders"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_order_assignments" ADD CONSTRAINT "work_order_assignments_tenant_member_fk" FOREIGN KEY ("tenant_id","member_id") REFERENCES "public"."organization_members"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_order_tasks" ADD CONSTRAINT "work_order_tasks_tenant_id_organizations_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_order_tasks" ADD CONSTRAINT "work_order_tasks_tenant_order_fk" FOREIGN KEY ("tenant_id","work_order_id") REFERENCES "public"."work_orders"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_order_tasks" ADD CONSTRAINT "work_order_tasks_tenant_done_by_fk" FOREIGN KEY ("tenant_id","done_by_member_id") REFERENCES "public"."organization_members"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_tenant_id_organizations_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_tenant_request_fk" FOREIGN KEY ("tenant_id","request_id") REFERENCES "public"."maintenance_requests"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "work_logs_tenant_order_created_idx" ON "work_logs" USING btree ("tenant_id","work_order_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "work_order_assignments_live_member_unique" ON "work_order_assignments" USING btree ("tenant_id","work_order_id","member_id") WHERE unassigned_at is null;--> statement-breakpoint
CREATE INDEX "work_order_assignments_tenant_assignee_order_idx" ON "work_order_assignments" USING btree ("tenant_id","member_id","work_order_id");--> statement-breakpoint
CREATE INDEX "work_orders_tenant_status_scheduled_idx" ON "work_orders" USING btree ("tenant_id","status","scheduled_at");--> statement-breakpoint
CREATE INDEX "work_orders_tenant_request_idx" ON "work_orders" USING btree ("tenant_id","request_id");