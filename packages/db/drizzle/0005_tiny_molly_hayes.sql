CREATE TABLE "organization_directory" (
	"organization_id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "organization_directory" ADD CONSTRAINT "organization_directory_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "organization_directory_name_lower_idx" ON "organization_directory" USING btree (lower("name"));--> statement-breakpoint
CREATE INDEX "organization_directory_slug_idx" ON "organization_directory" USING btree ("slug");