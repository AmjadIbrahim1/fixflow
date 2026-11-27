-- ---------------------------------------------------------------------------
-- Reading your own memberships before any tenant context exists (P3-T8).
--
-- The tenant resolver starts every authenticated request by asking "which
-- organizations does this user belong to?". `organization_members` is
-- tenant-owned, so with no tenant set the isolation policy returns nothing — a
-- chicken-and-egg problem: the context needed to read the row is derived from
-- the row.
--
-- This policy grants exactly one extra thing: a request may read the membership
-- rows belonging to the user named in `app.current_user`, a transaction-local
-- setting written by `withUser()`. It is `FOR SELECT`, so every write still
-- requires a tenant context, and it is *permissive* alongside the isolation
-- policy (PostgreSQL ORs permissive policies), so nothing that could read those
-- rows before loses that ability.
--
-- What it does not grant: another user's memberships, in any tenant; any read
-- when the setting is absent (the cast yields NULL, and `user_id = NULL` is
-- never true); or any write outside the tenant context.
-- ---------------------------------------------------------------------------

alter table "organization_members" force row level security;

create policy "organization_members_self_read" on "organization_members"
	for select
	using ("user_id" = nullif(current_setting('app.current_user', true), '')::uuid);
