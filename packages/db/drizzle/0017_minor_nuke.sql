CREATE TABLE "sla_escalations" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"instance_id" uuid NOT NULL,
	"level" integer NOT NULL,
	"reason" text NOT NULL,
	"notified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sla_escalations_tenant_instance_level_unique" UNIQUE("tenant_id","instance_id","level"),
	CONSTRAINT "sla_escalations_level_positive" CHECK ("sla_escalations"."level" >= 1),
	CONSTRAINT "sla_escalations_reason_known" CHECK ("sla_escalations"."reason" in ('response_missed', 'resolution_missed', 'repeat_breach'))
);
--> statement-breakpoint
CREATE TABLE "sla_instances" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"policy_id" uuid NOT NULL,
	"policy_version" integer NOT NULL,
	"priority_multiplier" numeric(4, 2) DEFAULT '1.00' NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"response_due_at" timestamp with time zone NOT NULL,
	"response_met_at" timestamp with time zone,
	"resolution_due_at" timestamp with time zone NOT NULL,
	"completed_at" timestamp with time zone,
	"paused_total_seconds" integer DEFAULT 0 NOT NULL,
	"paused_at" timestamp with time zone,
	"breached_at" timestamp with time zone,
	"escalation_level" integer DEFAULT 0 NOT NULL,
	"reopen_count" integer DEFAULT 0 NOT NULL,
	"next_check_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sla_instances_tenant_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "sla_instances_tenant_request_unique" UNIQUE("tenant_id","request_id"),
	CONSTRAINT "sla_instances_policy_version_positive" CHECK ("sla_instances"."policy_version" >= 1),
	CONSTRAINT "sla_instances_paused_non_negative" CHECK ("sla_instances"."paused_total_seconds" >= 0),
	CONSTRAINT "sla_instances_escalation_non_negative" CHECK ("sla_instances"."escalation_level" >= 0),
	CONSTRAINT "sla_instances_reopen_non_negative" CHECK ("sla_instances"."reopen_count" >= 0),
	CONSTRAINT "sla_instances_targets_ordered" CHECK ("sla_instances"."resolution_due_at" >= "sla_instances"."response_due_at")
);
--> statement-breakpoint
CREATE TABLE "sla_policies" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_from_id" uuid,
	"category_id" uuid,
	"response_minutes" integer NOT NULL,
	"resolution_minutes" integer NOT NULL,
	"pause_statuses" text[] DEFAULT '{waiting_parts}'::text[] NOT NULL,
	"critical_multiplier" numeric(4, 2) DEFAULT '0.50' NOT NULL,
	"high_multiplier" numeric(4, 2) DEFAULT '0.75' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sla_policies_tenant_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "sla_policies_tenant_name_version_unique" UNIQUE("tenant_id","name","version"),
	CONSTRAINT "sla_policies_name_not_blank" CHECK (length(btrim("sla_policies"."name")) between 1 and 80),
	CONSTRAINT "sla_policies_version_positive" CHECK ("sla_policies"."version" >= 1),
	CONSTRAINT "sla_policies_response_positive" CHECK ("sla_policies"."response_minutes" >= 1),
	CONSTRAINT "sla_policies_resolution_not_before_response" CHECK ("sla_policies"."resolution_minutes" >= "sla_policies"."response_minutes"),
	CONSTRAINT "sla_policies_pause_statuses_known" CHECK ("sla_policies"."pause_statuses" <@ array['waiting_parts']::text[]),
	CONSTRAINT "sla_policies_multipliers_in_range" CHECK ("sla_policies"."critical_multiplier" > 0 and "sla_policies"."critical_multiplier" <= 1
          and "sla_policies"."high_multiplier" > 0 and "sla_policies"."high_multiplier" <= 1),
	CONSTRAINT "sla_policies_not_own_predecessor" CHECK ("sla_policies"."id" <> "sla_policies"."created_from_id")
);
--> statement-breakpoint
ALTER TABLE "sla_escalations" ADD CONSTRAINT "sla_escalations_tenant_id_organizations_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sla_escalations" ADD CONSTRAINT "sla_escalations_tenant_instance_fk" FOREIGN KEY ("tenant_id","instance_id") REFERENCES "public"."sla_instances"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sla_instances" ADD CONSTRAINT "sla_instances_tenant_id_organizations_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sla_instances" ADD CONSTRAINT "sla_instances_tenant_request_fk" FOREIGN KEY ("tenant_id","request_id") REFERENCES "public"."maintenance_requests"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sla_instances" ADD CONSTRAINT "sla_instances_tenant_policy_fk" FOREIGN KEY ("tenant_id","policy_id") REFERENCES "public"."sla_policies"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sla_policies" ADD CONSTRAINT "sla_policies_tenant_id_organizations_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sla_policies" ADD CONSTRAINT "sla_policies_tenant_category_fk" FOREIGN KEY ("tenant_id","category_id") REFERENCES "public"."maintenance_categories"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sla_policies" ADD CONSTRAINT "sla_policies_tenant_created_from_fk" FOREIGN KEY ("tenant_id","created_from_id") REFERENCES "public"."sla_policies"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sla_escalations_tenant_instance_idx" ON "sla_escalations" USING btree ("tenant_id","instance_id");--> statement-breakpoint
CREATE INDEX "sla_instances_open_due_idx" ON "sla_instances" USING btree ("tenant_id","next_check_at") WHERE "sla_instances"."completed_at" is null;--> statement-breakpoint
CREATE INDEX "sla_instances_tenant_due_idx" ON "sla_instances" USING btree ("tenant_id","resolution_due_at");--> statement-breakpoint
CREATE UNIQUE INDEX "sla_policies_active_category_unique" ON "sla_policies" USING btree ("tenant_id","category_id") WHERE "sla_policies"."is_active" and "sla_policies"."category_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "sla_policies_active_default_unique" ON "sla_policies" USING btree ("tenant_id") WHERE "sla_policies"."is_active" and "sla_policies"."category_id" is null;--> statement-breakpoint
CREATE INDEX "sla_policies_tenant_active_idx" ON "sla_policies" USING btree ("tenant_id","is_active");