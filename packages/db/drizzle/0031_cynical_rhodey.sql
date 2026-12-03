CREATE TABLE "vendor_quotes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"work_order_id" uuid NOT NULL,
	"vendor_id" uuid NOT NULL,
	"amount" numeric(12, 2) NOT NULL,
	"currency" text DEFAULT 'EGP' NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"note" text,
	"submitted_at" timestamp with time zone,
	"decided_at" timestamp with time zone,
	"decided_by_member_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vendor_quotes_status_check" CHECK ("vendor_quotes"."status" in ('draft', 'submitted', 'approved', 'rejected')),
	CONSTRAINT "vendor_quotes_amount_range" CHECK ("vendor_quotes"."amount" >= 0 and "vendor_quotes"."amount" < 10000000000),
	CONSTRAINT "vendor_quotes_currency_egp" CHECK ("vendor_quotes"."currency" = 'EGP'),
	CONSTRAINT "vendor_quotes_note_length" CHECK ("vendor_quotes"."note" is null or length("vendor_quotes"."note") <= 1000),
	CONSTRAINT "vendor_quotes_submission_matches_status" CHECK (("vendor_quotes"."status" = 'draft') = ("vendor_quotes"."submitted_at" is null)),
	CONSTRAINT "vendor_quotes_decision_matches_status" CHECK ((("vendor_quotes"."status" in ('approved', 'rejected')) = ("vendor_quotes"."decided_at" is not null and "vendor_quotes"."decided_by_member_id" is not null)))
);
--> statement-breakpoint
CREATE TABLE "vendors" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"contact_name" text,
	"email" text,
	"phone" text,
	"notes" text,
	"user_id" uuid,
	"is_active" boolean DEFAULT true NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vendors_tenant_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "vendors_name_not_blank" CHECK (length(btrim("vendors"."name")) between 1 and 120),
	CONSTRAINT "vendors_email_shape" CHECK ("vendors"."email" is null or ("vendors"."email" = lower("vendors"."email") and position('@' in "vendors"."email") > 1 and length("vendors"."email") between 3 and 254)),
	CONSTRAINT "vendors_phone_shape" CHECK ("vendors"."phone" is null or (length(btrim("vendors"."phone")) between 3 and 40))
);
--> statement-breakpoint
CREATE TABLE "work_order_vendor_assignments" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"work_order_id" uuid NOT NULL,
	"vendor_id" uuid NOT NULL,
	"assigned_by_member_id" uuid,
	"assigned_at" timestamp with time zone DEFAULT now() NOT NULL,
	"unassigned_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "vendor_quotes" ADD CONSTRAINT "vendor_quotes_tenant_id_organizations_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_quotes" ADD CONSTRAINT "vendor_quotes_tenant_order_fk" FOREIGN KEY ("tenant_id","work_order_id") REFERENCES "public"."work_orders"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_quotes" ADD CONSTRAINT "vendor_quotes_tenant_vendor_fk" FOREIGN KEY ("tenant_id","vendor_id") REFERENCES "public"."vendors"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_quotes" ADD CONSTRAINT "vendor_quotes_tenant_decider_fk" FOREIGN KEY ("tenant_id","decided_by_member_id") REFERENCES "public"."organization_members"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendors" ADD CONSTRAINT "vendors_tenant_id_organizations_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendors" ADD CONSTRAINT "vendors_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_order_vendor_assignments" ADD CONSTRAINT "work_order_vendor_assignments_tenant_id_organizations_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_order_vendor_assignments" ADD CONSTRAINT "work_order_vendor_assignments_tenant_order_fk" FOREIGN KEY ("tenant_id","work_order_id") REFERENCES "public"."work_orders"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_order_vendor_assignments" ADD CONSTRAINT "work_order_vendor_assignments_tenant_vendor_fk" FOREIGN KEY ("tenant_id","vendor_id") REFERENCES "public"."vendors"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_order_vendor_assignments" ADD CONSTRAINT "work_order_vendor_assignments_tenant_actor_fk" FOREIGN KEY ("tenant_id","assigned_by_member_id") REFERENCES "public"."organization_members"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "vendor_quotes_live_offer_unique" ON "vendor_quotes" USING btree ("tenant_id","work_order_id","vendor_id") WHERE status in ('draft', 'submitted');--> statement-breakpoint
CREATE INDEX "vendor_quotes_tenant_order_idx" ON "vendor_quotes" USING btree ("tenant_id","work_order_id","created_at");--> statement-breakpoint
CREATE INDEX "vendor_quotes_tenant_status_idx" ON "vendor_quotes" USING btree ("tenant_id","status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "vendors_tenant_name_unique" ON "vendors" USING btree ("tenant_id","name") WHERE deleted_at is null;--> statement-breakpoint
CREATE UNIQUE INDEX "vendors_tenant_user_unique" ON "vendors" USING btree ("tenant_id","user_id") WHERE user_id is not null and deleted_at is null;--> statement-breakpoint
CREATE INDEX "vendors_tenant_active_idx" ON "vendors" USING btree ("tenant_id","is_active","name");--> statement-breakpoint
CREATE UNIQUE INDEX "work_order_vendor_assignments_live_order_unique" ON "work_order_vendor_assignments" USING btree ("tenant_id","work_order_id") WHERE unassigned_at is null;--> statement-breakpoint
CREATE INDEX "work_order_vendor_assignments_tenant_vendor_idx" ON "work_order_vendor_assignments" USING btree ("tenant_id","vendor_id","work_order_id");