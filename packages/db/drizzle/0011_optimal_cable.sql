ALTER TABLE "assets" ADD CONSTRAINT "assets_tenant_id_unique" UNIQUE("tenant_id","id");--> statement-breakpoint
CREATE TABLE "activity_events" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"type" text NOT NULL,
	"actor_member_id" uuid,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "maintenance_requests" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"code" text NOT NULL,
	"property_id" uuid NOT NULL,
	"building_id_snapshot" uuid,
	"unit_id" uuid,
	"category_id" uuid,
	"asset_id" uuid,
	"requester_member_id" uuid NOT NULL,
	"title" text NOT NULL,
	"description" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"priority" text DEFAULT 'medium' NOT NULL,
	"source" text DEFAULT 'web' NOT NULL,
	"is_emergency" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"reopen_count" integer DEFAULT 0 NOT NULL,
	"resolved_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"cancelled_reason" text,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "maintenance_requests_tenant_code_unique" UNIQUE("tenant_id","code"),
	CONSTRAINT "maintenance_requests_tenant_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "maintenance_requests_status_check" CHECK ("maintenance_requests"."status" in ('pending', 'assigned', 'in_progress', 'waiting_parts', 'resolved', 'closed', 'rejected', 'cancelled')),
	CONSTRAINT "maintenance_requests_priority_check" CHECK ("maintenance_requests"."priority" in ('low', 'medium', 'high', 'critical')),
	CONSTRAINT "maintenance_requests_source_check" CHECK ("maintenance_requests"."source" in ('web', 'staff')),
	CONSTRAINT "maintenance_requests_title_not_blank" CHECK (length(btrim("maintenance_requests"."title")) between 1 and 140),
	CONSTRAINT "maintenance_requests_description_not_blank" CHECK (length(btrim("maintenance_requests"."description")) between 1 and 4000),
	CONSTRAINT "maintenance_requests_version_positive" CHECK ("maintenance_requests"."version" >= 1),
	CONSTRAINT "maintenance_requests_reopen_count_non_negative" CHECK ("maintenance_requests"."reopen_count" >= 0),
	CONSTRAINT "maintenance_requests_cancelled_needs_reason" CHECK ("maintenance_requests"."status" <> 'cancelled' or length(btrim(coalesce("maintenance_requests"."cancelled_reason", ''))) > 0),
	CONSTRAINT "maintenance_requests_closed_needs_timestamp" CHECK ("maintenance_requests"."status" <> 'closed' or "maintenance_requests"."closed_at" is not null)
);
--> statement-breakpoint
CREATE TABLE "related_requests" (
	"tenant_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"related_request_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "related_requests_pkey" PRIMARY KEY("request_id","related_request_id"),
	CONSTRAINT "related_requests_not_self" CHECK ("related_requests"."request_id" <> "related_requests"."related_request_id")
);
--> statement-breakpoint
CREATE TABLE "request_attachments" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"request_id" uuid,
	"uploaded_by_member_id" uuid NOT NULL,
	"storage_key" text NOT NULL,
	"original_name" text NOT NULL,
	"content_type" text NOT NULL,
	"byte_size" integer NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "request_attachments_status_check" CHECK ("request_attachments"."status" in ('pending', 'attached')),
	CONSTRAINT "request_attachments_byte_size_positive" CHECK ("request_attachments"."byte_size" > 0),
	CONSTRAINT "request_attachments_status_matches_request" CHECK (("request_attachments"."status" = 'attached') = ("request_attachments"."request_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "request_comments" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"author_member_id" uuid NOT NULL,
	"body" text NOT NULL,
	"visibility" text DEFAULT 'public' NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "request_comments_visibility_check" CHECK ("request_comments"."visibility" in ('public', 'internal')),
	CONSTRAINT "request_comments_body_not_blank" CHECK (length(btrim("request_comments"."body")) between 1 and 4000)
);
--> statement-breakpoint
CREATE TABLE "request_counters" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"last_value" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "request_counters_last_value_non_negative" CHECK ("request_counters"."last_value" >= 0)
);
--> statement-breakpoint
ALTER TABLE "activity_events" ADD CONSTRAINT "activity_events_tenant_id_organizations_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activity_events" ADD CONSTRAINT "activity_events_tenant_request_fk" FOREIGN KEY ("tenant_id","request_id") REFERENCES "public"."maintenance_requests"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activity_events" ADD CONSTRAINT "activity_events_tenant_actor_fk" FOREIGN KEY ("tenant_id","actor_member_id") REFERENCES "public"."organization_members"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance_requests" ADD CONSTRAINT "maintenance_requests_tenant_id_organizations_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance_requests" ADD CONSTRAINT "maintenance_requests_tenant_property_fk" FOREIGN KEY ("tenant_id","property_id") REFERENCES "public"."properties"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance_requests" ADD CONSTRAINT "maintenance_requests_tenant_unit_fk" FOREIGN KEY ("tenant_id","unit_id") REFERENCES "public"."units"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance_requests" ADD CONSTRAINT "maintenance_requests_tenant_category_fk" FOREIGN KEY ("tenant_id","category_id") REFERENCES "public"."maintenance_categories"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance_requests" ADD CONSTRAINT "maintenance_requests_tenant_asset_fk" FOREIGN KEY ("tenant_id","asset_id") REFERENCES "public"."assets"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance_requests" ADD CONSTRAINT "maintenance_requests_tenant_requester_fk" FOREIGN KEY ("tenant_id","requester_member_id") REFERENCES "public"."organization_members"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "related_requests" ADD CONSTRAINT "related_requests_tenant_id_organizations_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "related_requests" ADD CONSTRAINT "related_requests_tenant_request_fk" FOREIGN KEY ("tenant_id","request_id") REFERENCES "public"."maintenance_requests"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "related_requests" ADD CONSTRAINT "related_requests_tenant_related_fk" FOREIGN KEY ("tenant_id","related_request_id") REFERENCES "public"."maintenance_requests"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_attachments" ADD CONSTRAINT "request_attachments_tenant_id_organizations_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_attachments" ADD CONSTRAINT "request_attachments_tenant_request_fk" FOREIGN KEY ("tenant_id","request_id") REFERENCES "public"."maintenance_requests"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_attachments" ADD CONSTRAINT "request_attachments_tenant_uploader_fk" FOREIGN KEY ("tenant_id","uploaded_by_member_id") REFERENCES "public"."organization_members"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_comments" ADD CONSTRAINT "request_comments_tenant_id_organizations_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_comments" ADD CONSTRAINT "request_comments_tenant_request_fk" FOREIGN KEY ("tenant_id","request_id") REFERENCES "public"."maintenance_requests"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_comments" ADD CONSTRAINT "request_comments_tenant_author_fk" FOREIGN KEY ("tenant_id","author_member_id") REFERENCES "public"."organization_members"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_counters" ADD CONSTRAINT "request_counters_tenant_id_organizations_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "activity_events_tenant_request_created_idx" ON "activity_events" USING btree ("tenant_id","request_id","created_at");--> statement-breakpoint
CREATE INDEX "maintenance_requests_tenant_status_created_idx" ON "maintenance_requests" USING btree ("tenant_id","status","created_at");--> statement-breakpoint
CREATE INDEX "maintenance_requests_tenant_priority_created_idx" ON "maintenance_requests" USING btree ("tenant_id","priority","created_at");--> statement-breakpoint
CREATE INDEX "maintenance_requests_tenant_unit_created_idx" ON "maintenance_requests" USING btree ("tenant_id","unit_id","created_at");--> statement-breakpoint
CREATE INDEX "maintenance_requests_tenant_requester_idx" ON "maintenance_requests" USING btree ("tenant_id","requester_member_id");--> statement-breakpoint
CREATE INDEX "related_requests_tenant_related_idx" ON "related_requests" USING btree ("tenant_id","related_request_id");--> statement-breakpoint
CREATE INDEX "request_attachments_tenant_status_created_idx" ON "request_attachments" USING btree ("tenant_id","status","created_at");--> statement-breakpoint
CREATE INDEX "request_attachments_tenant_request_idx" ON "request_attachments" USING btree ("tenant_id","request_id");--> statement-breakpoint
CREATE INDEX "request_comments_tenant_request_created_idx" ON "request_comments" USING btree ("tenant_id","request_id","created_at");--> statement-breakpoint
