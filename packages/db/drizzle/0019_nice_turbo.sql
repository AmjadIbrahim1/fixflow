CREATE TABLE "processed_jobs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"queue_name" text NOT NULL,
	"job_id" text NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "processed_jobs_tenant_queue_job_unique" UNIQUE("tenant_id","queue_name","job_id"),
	CONSTRAINT "processed_jobs_queue_not_blank" CHECK (length(btrim("processed_jobs"."queue_name")) between 1 and 64),
	CONSTRAINT "processed_jobs_job_id_not_blank" CHECK (length(btrim("processed_jobs"."job_id")) between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "processed_jobs" ADD CONSTRAINT "processed_jobs_tenant_id_organizations_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "processed_jobs_tenant_processed_idx" ON "processed_jobs" USING btree ("tenant_id","processed_at");