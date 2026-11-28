CREATE TABLE "maintenance_categories" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"parent_id" uuid,
	"name_ar" text NOT NULL,
	"name_en" text NOT NULL,
	"default_priority" text DEFAULT 'medium' NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"is_disabled" boolean DEFAULT false NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "maintenance_categories_tenant_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "maintenance_categories_name_ar_not_blank" CHECK (length(btrim("maintenance_categories"."name_ar")) between 1 and 80),
	CONSTRAINT "maintenance_categories_name_en_not_blank" CHECK (length(btrim("maintenance_categories"."name_en")) between 1 and 80),
	CONSTRAINT "maintenance_categories_priority_check" CHECK ("maintenance_categories"."default_priority" in ('low', 'medium', 'high', 'critical')),
	CONSTRAINT "maintenance_categories_not_own_parent" CHECK ("maintenance_categories"."id" <> "maintenance_categories"."parent_id")
);
--> statement-breakpoint
ALTER TABLE "maintenance_categories" ADD CONSTRAINT "maintenance_categories_tenant_id_organizations_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance_categories" ADD CONSTRAINT "maintenance_categories_tenant_parent_fk" FOREIGN KEY ("tenant_id","parent_id") REFERENCES "public"."maintenance_categories"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "maintenance_categories_tenant_parent_idx" ON "maintenance_categories" USING btree ("tenant_id","parent_id","sort");