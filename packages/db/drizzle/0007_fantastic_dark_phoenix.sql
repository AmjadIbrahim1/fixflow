CREATE TABLE "buildings" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"name" text NOT NULL,
	"floors" integer,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "buildings_tenant_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "buildings_name_not_blank" CHECK (length(btrim("buildings"."name")) between 1 and 120),
	CONSTRAINT "buildings_floors_range" CHECK ("buildings"."floors" is null or "buildings"."floors" between 0 and 300)
);
--> statement-breakpoint
CREATE TABLE "properties" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"code" text NOT NULL,
	"address" text,
	"city" text,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "properties_tenant_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "properties_name_not_blank" CHECK (length(btrim("properties"."name")) between 1 and 120),
	CONSTRAINT "properties_code_format" CHECK ("properties"."code" ~ '^[A-Za-z0-9][A-Za-z0-9_-]*$' and length("properties"."code") between 1 and 32)
);
--> statement-breakpoint
CREATE TABLE "units" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"building_id" uuid NOT NULL,
	"label" text NOT NULL,
	"floor" integer DEFAULT 0 NOT NULL,
	"bedrooms" integer,
	"status" text DEFAULT 'vacant' NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "units_tenant_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "units_label_not_blank" CHECK (length(btrim("units"."label")) between 1 and 40),
	CONSTRAINT "units_floor_range" CHECK ("units"."floor" between -10 and 200),
	CONSTRAINT "units_bedrooms_range" CHECK ("units"."bedrooms" is null or "units"."bedrooms" between 0 and 20),
	CONSTRAINT "units_status_check" CHECK ("units"."status" in ('vacant', 'occupied'))
);
--> statement-breakpoint
CREATE TABLE "unit_members" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"unit_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"relation" text DEFAULT 'occupant' NOT NULL,
	"is_primary" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "unit_members_tenant_unit_member_unique" UNIQUE("tenant_id","unit_id","member_id"),
	CONSTRAINT "unit_members_relation_check" CHECK ("unit_members"."relation" in ('owner', 'tenant', 'occupant'))
);
--> statement-breakpoint
CREATE TABLE "assets" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"unit_id" uuid,
	"category" text NOT NULL,
	"name" text NOT NULL,
	"serial" text,
	"installed_at" timestamp with time zone,
	"status" text DEFAULT 'active' NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assets_category_not_blank" CHECK (length(btrim("assets"."category")) between 1 and 60),
	CONSTRAINT "assets_name_not_blank" CHECK (length(btrim("assets"."name")) between 1 and 120),
	CONSTRAINT "assets_status_check" CHECK ("assets"."status" in ('active', 'retired'))
);
--> statement-breakpoint
ALTER TABLE "buildings" ADD CONSTRAINT "buildings_tenant_id_organizations_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "buildings" ADD CONSTRAINT "buildings_tenant_property_fk" FOREIGN KEY ("tenant_id","property_id") REFERENCES "public"."properties"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_tenant_id_organizations_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "units" ADD CONSTRAINT "units_tenant_id_organizations_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "units" ADD CONSTRAINT "units_tenant_building_fk" FOREIGN KEY ("tenant_id","building_id") REFERENCES "public"."buildings"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unit_members" ADD CONSTRAINT "unit_members_tenant_id_organizations_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unit_members" ADD CONSTRAINT "unit_members_tenant_unit_fk" FOREIGN KEY ("tenant_id","unit_id") REFERENCES "public"."units"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unit_members" ADD CONSTRAINT "unit_members_tenant_member_fk" FOREIGN KEY ("tenant_id","member_id") REFERENCES "public"."organization_members"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_tenant_id_organizations_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_tenant_property_fk" FOREIGN KEY ("tenant_id","property_id") REFERENCES "public"."properties"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_tenant_unit_fk" FOREIGN KEY ("tenant_id","unit_id") REFERENCES "public"."units"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "buildings_tenant_property_name_unique" ON "buildings" USING btree ("tenant_id","property_id","name") WHERE deleted_at is null;--> statement-breakpoint
CREATE INDEX "buildings_tenant_property_idx" ON "buildings" USING btree ("tenant_id","property_id");--> statement-breakpoint
CREATE UNIQUE INDEX "properties_tenant_code_unique" ON "properties" USING btree ("tenant_id","code") WHERE deleted_at is null;--> statement-breakpoint
CREATE INDEX "properties_tenant_deleted_idx" ON "properties" USING btree ("tenant_id","deleted_at");--> statement-breakpoint
CREATE INDEX "properties_tenant_city_idx" ON "properties" USING btree ("tenant_id","city");--> statement-breakpoint
CREATE UNIQUE INDEX "units_tenant_building_label_unique" ON "units" USING btree ("tenant_id","building_id","label") WHERE deleted_at is null;--> statement-breakpoint
CREATE INDEX "units_tenant_building_idx" ON "units" USING btree ("tenant_id","building_id");--> statement-breakpoint
CREATE UNIQUE INDEX "unit_members_one_primary_per_unit" ON "unit_members" USING btree ("tenant_id","unit_id") WHERE is_primary;--> statement-breakpoint
CREATE INDEX "unit_members_tenant_member_idx" ON "unit_members" USING btree ("tenant_id","member_id");--> statement-breakpoint
CREATE UNIQUE INDEX "assets_tenant_serial_unique" ON "assets" USING btree ("tenant_id","serial") WHERE serial is not null and deleted_at is null;--> statement-breakpoint
CREATE INDEX "assets_tenant_property_idx" ON "assets" USING btree ("tenant_id","property_id");--> statement-breakpoint
CREATE INDEX "assets_tenant_unit_idx" ON "assets" USING btree ("tenant_id","unit_id");--> statement-breakpoint
CREATE INDEX "assets_tenant_status_idx" ON "assets" USING btree ("tenant_id","status","deleted_at");