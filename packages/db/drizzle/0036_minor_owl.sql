CREATE TABLE "invoice_lines" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"description" text NOT NULL,
	"amount" numeric(12, 2) NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invoice_lines_description_not_blank" CHECK (length(btrim("invoice_lines"."description")) between 1 and 300),
	CONSTRAINT "invoice_lines_amount_range" CHECK ("invoice_lines"."amount" >= 0 and "invoice_lines"."amount" < 10000000000),
	CONSTRAINT "invoice_lines_position_non_negative" CHECK ("invoice_lines"."position" >= 0)
);
--> statement-breakpoint
CREATE TABLE "invoices" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"invoice_number" text NOT NULL,
	"work_order_id" uuid NOT NULL,
	"currency" text DEFAULT 'EGP' NOT NULL,
	"subtotal" numeric(12, 2) DEFAULT '0' NOT NULL,
	"tax" numeric(12, 2) DEFAULT '0' NOT NULL,
	"total" numeric(12, 2) DEFAULT '0' NOT NULL,
	"tax_rate_basis_points" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"issued_at" timestamp with time zone,
	"due_at" timestamp with time zone,
	"voided_at" timestamp with time zone,
	"void_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invoices_tenant_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "invoices_tenant_number_unique" UNIQUE("tenant_id","invoice_number"),
	CONSTRAINT "invoices_status_check" CHECK ("invoices"."status" in ('draft', 'issued', 'partially_paid', 'paid', 'void')),
	CONSTRAINT "invoices_currency_egp" CHECK ("invoices"."currency" = 'EGP'),
	CONSTRAINT "invoices_number_not_blank" CHECK (length(btrim("invoices"."invoice_number")) between 1 and 40),
	CONSTRAINT "invoices_totals_non_negative" CHECK ("invoices"."subtotal" >= 0 and "invoices"."tax" >= 0 and "invoices"."total" >= 0),
	CONSTRAINT "invoices_total_is_sum" CHECK ("invoices"."total" = "invoices"."subtotal" + "invoices"."tax"),
	CONSTRAINT "invoices_tax_rate_range" CHECK ("invoices"."tax_rate_basis_points" between 0 and 10000),
	CONSTRAINT "invoices_tax_matches_rate" CHECK ("invoices"."tax" = round("invoices"."subtotal" * "invoices"."tax_rate_basis_points" / 10000.0, 2)),
	CONSTRAINT "invoices_issued_matches_status" CHECK ("invoices"."status" = 'void' or (("invoices"."status" in ('issued', 'partially_paid', 'paid')) = ("invoices"."issued_at" is not null))),
	CONSTRAINT "invoices_void_matches_status" CHECK ((("invoices"."status" = 'void') = ("invoices"."voided_at" is not null and "invoices"."void_reason" is not null and length(btrim("invoices"."void_reason")) between 1 and 500))),
	CONSTRAINT "invoices_due_after_issue" CHECK ("invoices"."due_at" is null or "invoices"."issued_at" is null or "invoices"."due_at" >= "invoices"."issued_at")
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"amount" numeric(12, 2) NOT NULL,
	"method" text NOT NULL,
	"reference" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payments_method_check" CHECK ("payments"."method" in ('cash', 'bank_transfer', 'cheque')),
	CONSTRAINT "payments_amount_range" CHECK ("payments"."amount" > 0 and "payments"."amount" < 10000000000),
	CONSTRAINT "payments_reference_length" CHECK ("payments"."reference" is null or length(btrim("payments"."reference")) between 1 and 100)
);
--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_tenant_id_organizations_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_tenant_invoice_fk" FOREIGN KEY ("tenant_id","invoice_id") REFERENCES "public"."invoices"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_tenant_id_organizations_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_tenant_order_fk" FOREIGN KEY ("tenant_id","work_order_id") REFERENCES "public"."work_orders"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_tenant_id_organizations_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_tenant_invoice_fk" FOREIGN KEY ("tenant_id","invoice_id") REFERENCES "public"."invoices"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "invoice_lines_tenant_invoice_position_idx" ON "invoice_lines" USING btree ("tenant_id","invoice_id","position");--> statement-breakpoint
CREATE INDEX "invoices_tenant_status_created_idx" ON "invoices" USING btree ("tenant_id","status","created_at");--> statement-breakpoint
CREATE INDEX "invoices_tenant_order_idx" ON "invoices" USING btree ("tenant_id","work_order_id");--> statement-breakpoint
CREATE INDEX "payments_tenant_invoice_received_idx" ON "payments" USING btree ("tenant_id","invoice_id","received_at");