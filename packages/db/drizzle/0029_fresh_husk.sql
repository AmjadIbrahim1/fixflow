CREATE TABLE "invitations" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"email" text NOT NULL,
	"role_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"invited_by" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"accepted_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invitations_email_lowercase" CHECK ("invitations"."email" = lower("invitations"."email")),
	CONSTRAINT "invitations_email_shape" CHECK (length("invitations"."email") between 3 and 254 and position('@' in "invitations"."email") > 1),
	CONSTRAINT "invitations_settled_once" CHECK (("invitations"."accepted_at" is null or "invitations"."revoked_at" is null)),
	CONSTRAINT "invitations_expiry_after_issue" CHECK ("invitations"."expires_at" > "invitations"."created_at")
);
--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_tenant_id_organizations_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_invited_by_users_id_fk" FOREIGN KEY ("invited_by") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_role_fk" FOREIGN KEY ("tenant_id","role_id") REFERENCES "public"."roles"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "invitations_token_hash_unique" ON "invitations" USING btree ("token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "invitations_live_email_unique" ON "invitations" USING btree ("tenant_id","email") WHERE "invitations"."accepted_at" is null and "invitations"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "invitations_tenant_created_idx" ON "invitations" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "invitations_expires_at_idx" ON "invitations" USING btree ("expires_at");--> statement-breakpoint
-- ---------------------------------------------------------------------------
-- Tenant isolation and the accept-a-link exception (P10-T2).
--
-- The first policy is the standard one every tenant table carries: ENABLE +
-- FORCE, predicate reading `app.current_tenant`. FORCE matters here as much as
-- anywhere — without it the table owner (what an ad-hoc query connects as) would
-- read every tenant's outstanding invitations, including the addresses people
-- were invited at.
--
-- The second policy exists because acceptance has no tenant yet: the whole point
-- of the lookup is to discover which tenant the token belongs to. It grants one
-- `FOR SELECT` on the single row whose `token_hash` matches a setting written
-- transaction-locally by `withInvitationToken()`. Because it is permissive
-- alongside the isolation policy, PostgreSQL ORs the two and a tenant keeps
-- reading its own rows exactly as before. What it does not grant: any write, any
-- row without the setting, or any row whose hash is not the caller's own bearer
-- credential (a SHA-256 of a 256-bit random value).
-- ---------------------------------------------------------------------------
alter table "invitations" enable row level security;
alter table "invitations" force row level security;
create policy "invitations_tenant_isolation" on "invitations"
	for all
	using ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid)
	with check ("tenant_id" = nullif(current_setting('app.current_tenant', true), '')::uuid);--> statement-breakpoint
create policy "invitations_token_read" on "invitations"
	for select
	using ("token_hash" = nullif(current_setting('app.invitation_token', true), ''));
