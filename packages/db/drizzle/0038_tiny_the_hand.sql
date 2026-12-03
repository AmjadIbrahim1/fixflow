CREATE TABLE "invoice_counters" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"last_value" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "invoice_counters_last_value_non_negative" CHECK ("invoice_counters"."last_value" >= 0)
);
--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "created_by_member_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "issued_pdf_key" text;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "issued_pdf_hash" text;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "issued_pdf_byte_size" integer;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "issued_pdf_created_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "recorded_by_member_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "invoice_counters" ADD CONSTRAINT "invoice_counters_tenant_id_organizations_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_tenant_creator_fk" FOREIGN KEY ("tenant_id","created_by_member_id") REFERENCES "public"."organization_members"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_tenant_recorder_fk" FOREIGN KEY ("tenant_id","recorded_by_member_id") REFERENCES "public"."organization_members"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_active_order_unique" ON "invoices" USING btree ("tenant_id","work_order_id") WHERE status <> 'void';--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_version_positive" CHECK ("invoices"."version" >= 1);--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_pdf_matches_status" CHECK (case
        when "invoices"."status" in ('issued', 'partially_paid', 'paid')
          then "invoices"."issued_pdf_key" is not null
            and "invoices"."issued_pdf_hash" is not null
            and "invoices"."issued_pdf_byte_size" > 0
            and "invoices"."issued_pdf_created_at" is not null
        when "invoices"."status" = 'draft'
          then "invoices"."issued_pdf_key" is null
            and "invoices"."issued_pdf_hash" is null
            and "invoices"."issued_pdf_byte_size" is null
            and "invoices"."issued_pdf_created_at" is null
        else true
      end);--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_pdf_snapshot_shape" CHECK (("invoices"."issued_pdf_key" is null or length("invoices"."issued_pdf_key") between 1 and 300)
        and ("invoices"."issued_pdf_hash" is null or "invoices"."issued_pdf_hash" ~ '^[0-9a-f]{64}$')
        and ("invoices"."issued_pdf_byte_size" is null or "invoices"."issued_pdf_byte_size" between 1 and 50000000));