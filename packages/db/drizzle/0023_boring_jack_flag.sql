CREATE TABLE "notification_preferences" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"type" text NOT NULL,
	"channel" text NOT NULL,
	"enabled" boolean NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_preferences_user_type_channel_unique" UNIQUE("user_id","type","channel"),
	CONSTRAINT "notification_preferences_type_known" CHECK ("notification_preferences"."type" in (
        'request_created',
        'request_status_changed',
        'request_comment',
        'work_order_assigned',
        'work_order_status_changed',
        'sla_breached'
      )),
	CONSTRAINT "notification_preferences_channel_known" CHECK ("notification_preferences"."channel" in ('in_app', 'email'))
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"recipient_member_id" uuid NOT NULL,
	"type" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"dedupe_key" text NOT NULL,
	"read_at" timestamp with time zone,
	"emailed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notifications_tenant_recipient_dedupe_unique" UNIQUE("tenant_id","recipient_member_id","dedupe_key"),
	CONSTRAINT "notifications_type_known" CHECK ("notifications"."type" in (
        'request_created',
        'request_status_changed',
        'request_comment',
        'work_order_assigned',
        'work_order_status_changed',
        'sla_breached'
      )),
	CONSTRAINT "notifications_dedupe_key_not_blank" CHECK (length(btrim("notifications"."dedupe_key")) between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_tenant_id_organizations_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_tenant_recipient_fk" FOREIGN KEY ("tenant_id","recipient_member_id") REFERENCES "public"."organization_members"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notifications_inbox_idx" ON "notifications" USING btree ("tenant_id","recipient_member_id","created_at");--> statement-breakpoint
CREATE INDEX "notifications_pending_email_idx" ON "notifications" USING btree ("tenant_id","emailed_at") WHERE "notifications"."emailed_at" is null;