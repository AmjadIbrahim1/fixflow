# Needs validation — prioritized leads

No severity is assigned. Each lead names the exact unresolved fact and the smallest safe check.

## Production environment template's SESSION_SECRET is not in the placeholder denylist

**Fingerprint:** `apps/api/src/config/env.ts:session-secret-placeholder-denylist-incomplete`

**Claimed root cause:** PLACEHOLDER_SECRETS omits the production.env.example placeholder and both loaders only enforce a 32-character minimum.

**Trace:**

- `infrastructure/compose/production.env.example:44` — Ships replace-with-a-long-random-value.
- `apps/api/src/config/env.ts:54` — Accepts any 32+ value not in PLACEHOLDER_SECRETS.
- `apps/api/src/server.ts:206` — Uses the value as the HMAC secret; line 272 also uses it for storage links.

**Blockers:**

- Source cannot establish whether a deployed API/worker actually uses the unmodified template value.

**Local next step:** Call loadEnv with replace-with-a-long-random-value and a valid base; it is accepted while the .env.example value is refused.
**Owner-observed check:** Owner compares the deployed secret hash with the published template value without printing it; rotate if equal.

## Concurrent category re-parents can commit a cycle or depth-4 node

**Fingerprint:** `apps/api/src/modules/categories/service.ts:reparent-tree-invariant-race`

**Claimed root cause:** The tree invariant is a check-then-act on an unlocked snapshot; no row lock or version predicate protects the parent_id write.

**Trace:**

- `apps/api/src/modules/categories/routes.ts:67` — category.manage route calls update.
- `apps/api/src/modules/categories/service.ts:122` — Cycle/depth checks use the loaded snapshot.
- `apps/api/src/modules/categories/service.ts:147` — Filters tenant/id/deleted_at only; no version/lock.

**Blockers:**

- Commit outcome depends on a READ COMMITTED interleaving.
- No sandbox/local PostgreSQL to run concurrent updates.

**Local next step:** Seed roots A and B; concurrently PATCH A parentId=B and B parentId=A through two manager sessions; assert the final graph has no cycle, and repeat with a depth-4 scenario.

## Invoice PDF rendering holds a tenant DB transaction across Chromium

**Fingerprint:** `billing.invoice-pdf.render-holds-db-transaction-starves-pool`

**Claimed root cause:** Slow external render work runs inside a tenant DB transaction while the renderer's acquire wait is unbounded and the shared pool is 10 clients.

**Trace:**

- `apps/api/src/modules/billing/routes.ts:79` — No per-route concurrency gate.
- `apps/api/src/modules/billing/service.ts:634` — Awaits renderer.render inside withTenant.
- `packages/db/src/client.ts:46` — max 10, 10s connection timeout.

**Blockers:**

- Starvation depends on Chromium launch/render duration, a runtime fact.
- No sandbox to run API, PostgreSQL and renderer concurrency.

**Local next step:** With a local PostgreSQL and a delayed renderer stub, fire ten concurrent draft-invoice PDF requests, then a second-tenant query; observe pool checkout and the 10s timeout, then repeat with a fast renderer as the control.

## Suspended member can rejoin and retain prior roles

**Fingerprint:** `fixflow.memberships.suspended-self-rejoin-retains-grants`

**Claimed root cause:** join's single-membership predicate ignores suspended rows and its upsert rewrites status without touching member_roles; suspend deliberately keeps them.

**Trace:**

- `apps/api/src/modules/memberships/routes.ts:48` — Self-service join.
- `apps/api/src/modules/memberships/service.ts:347` — Rejects only pending/active rows.
- `apps/api/src/modules/memberships/service.ts:398` — Sets active/pending without clearing member_roles.

**Blockers:**

- The self-restore variant requires an owner-observed tenant with joinApprovalRequired=false; the default is true.
- No sandbox to run login plus join against a suspended dummy membership.

**Local next step:** Seed a tenant with open enrolment, a suspended membership and a retained org_admin role; call join and assert the row becomes active with org_admin permissions without reactivate.
**Owner-observed check:** Owner checks whether any production tenant has organization.settings.joinApprovalRequired=false.

## Tenant purge leaves issued invoice PDF objects orphaned

**Fingerprint:** `fixflow.tenant-purge.issued-invoice-pdf-orphaned`

**Claimed root cause:** tenantStorageKeys enumerates only request_attachments.storage_key and the tenant cascade deletes invoices.issued_pdf_key, so invoice PDF objects are never deleted.

**Trace:**

- `apps/api/src/modules/organizations/settings-routes.ts:82` — Schedules tenant deletion.
- `apps/worker/src/main.ts:727` — Purge uses tenantStorageKeys.
- `packages/db/src/cleanup.ts:239` — Deletes the organization; invoices cascade while their PDF keys were never enumerated.

**Blockers:**

- The deployed object store's lifecycle policy is not in the repository.
- No sandbox to run the purge against a storage fixture.

**Local next step:** With STORAGE_DRIVER=local and two dummy tenants, create an issued invoice PDF and an attachment, run the purge key list then purge rows; assert the attachment key is gone and invoices/<tenant>/<invoice>.pdf remains.
**Owner-observed check:** Owner checks the R2 lifecycle rules for an expiration on the invoices/ prefix.

## Session touch can recreate a destroyed session without re-indexing it

**Fingerprint:** `fixflow:auth:session-touch-resurrects-destroyed-session`

**Claimed root cause:** touch/setActiveTenant write the session key without a conditional existence check and without re-adding the user-index member; destroyAllForUser removes both, so a later write recreates an unindexed live session.

**Trace:**

- `apps/api/src/modules/auth/routes.ts:99` — Reads the session and calls getMe.
- `apps/api/src/modules/auth/service.ts:542` — Calls touch after the session read when lastSeenAt is stale.
- `apps/api/src/modules/auth/session-store.ts:176` — Sets the session key unconditionally and only expires the index; it never sadds the id back.

**Blockers:**

- No OS-enforced sandbox; the read-before-destroy/write-after-destroy interleaving was not executed against Redis.

**Local next step:** With FakeRedis, pause getMe after read and before touch, run destroy/destroyAllForUser, then resume touch; assert the session key exists again while the user index no longer contains the id.

## Technician can edit or link any tenant maintenance request through the staff visibility predicate

**Fingerprint:** `maintenance.update-related.write-authz-isStaff`

**Claimed root cause:** Request write authorization is derived from the read-visibility predicate isStaff; neither update nor addRelated requires request.create or request.assign before writing.

**Trace:**

- `apps/api/src/modules/maintenance/routes.ts:88` — Mounted with tenantGuard only.
- `apps/api/src/modules/maintenance/service.ts:489` — loadVisibleRequest is the only authorization.
- `apps/api/src/modules/maintenance/activity.ts:148` — isStaff is request.view_all OR workorder.update_status.
- `apps/api/src/modules/maintenance/service.ts:528` — Writes metadata with no request.create/assign check.

**Blockers:**

- No sandbox/PostgreSQL to observe the unauthorized PATCH/related 200.
- Whether technicians may edit metadata is a product-policy question the source does not settle.

**Local next step:** Seed a tenant with a default technician and two requests owned by another member; PATCH one with priority/version and POST a related link; assert 200 today and 403/404 after the fix.

## Slug-history check in organization create races the rename advisory lock

**Fingerprint:** `organizations.create.slug-history-race`

**Claimed root cause:** create does not join the rename's pg_advisory_xact_lock and splits the history check and live insert across transactions.

**Trace:**

- `apps/api/src/modules/organizations/routes.ts:40` — Signed-in user picks a slug.
- `apps/api/src/modules/organizations/service.ts:142` — Reads slug_history on the pool with no lock.
- `apps/api/src/modules/organizations/settings.ts:250` — Returns the live directory row before history, so the old handle points to the new tenant.

**Blockers:**

- The overlap depends on a concurrent commit interleaving.
- No sandbox/local PostgreSQL to run two transactions.

**Local next step:** Open rename A to 'new' and hold it uncommitted after inserting 'old' into slug_history; run create B's history check for 'old' before A commits; commit A then let B insert and commit; assert slug 'old' is live for B and historic for A and resolveSlug('old') returns B.

## Stale preventive edit rewinds next_run_at and later makes the sweep retry a duplicate cycle

**Fingerprint:** `packages/db/preventive/cycle-unique-abort`

**Claimed root cause:** The edit's JS version comparison is not repeated in the UPDATE predicate, so a stale next_run_at overwrites the scan's advanced slot; generateCycle does not treat an existing cycle idempotently and the tenant loop has no error isolation.

**Trace:**

- `apps/api/src/modules/preventive/service.ts:286` — Reads next_run_at without a lock; version is checked only in JS.
- `packages/db/src/preventive.ts:150` — Locks due rows and generates the cycle, advancing next_run_at.
- `packages/db/src/preventive.ts:339` — The run insert hits the unique index on a retried cycle; the error escapes the tenant loop.

**Blockers:**

- Needs a deterministic interleaving of edit read, scan commit, stale edit write, and a later scan.
- No sandbox/local PostgreSQL to observe the 23505 and the sweep abort.

**Local next step:** Seed a due schedule; start an edit read then run the scan and commit; resume the stale edit; close the generated work order and run the scan again; assert the duplicate-cycle 23505 and the sweep abort under the current build.

## A live socket keeps stale staff permissions after a member is demoted

**Fingerprint:** `realtime.socket.stale-permissions-after-role-change`

**Claimed root cause:** Socket authorization is frozen at handshake and role changes neither evict sockets nor revalidate permissions.

**Trace:**

- `apps/api/src/realtime/routes.ts:46` — Writes current permissions into the ticket.
- `apps/api/src/realtime/socket-server.ts:227` — Copies claims into a Set never refreshed.
- `apps/api/src/modules/memberships/service.ts:816` — Changes roles without evicting sockets.
- `packages/shared/src/realtime.ts:181` — Internal comments are delivered to staff:<tenant>, a room the demoted socket holds.

**Blockers:**

- No sandbox with Socket.IO/Redis to observe staff-room delivery after a role change.
- Whether immediate revocation on role change is required is a product-policy question.

**Local next step:** Connect a technician socket, demote the membership, publish an internal comment and SLA breach; assert the same socket still receives both today and is evicted/refused after the fix.

## A realtime ticket issued before removal remains redeemable and joins tenant and staff rooms

**Fingerprint:** `realtime.ticket.revoked-membership-outstanding-ticket`

**Claimed root cause:** The realtime ticket is a self-contained capability with no session/membership version, and revocation only evicts currently connected sockets.

**Trace:**

- `apps/api/src/realtime/routes.ts:40` — Issues claims with a 60s TTL.
- `apps/api/src/realtime/tickets.ts:84` — Stores only userId/tenantId/membershipId/permissions.
- `apps/api/src/realtime/socket-server.ts:117` — Consumes the ticket and accepts it without rechecking membership.

**Blockers:**

- No sandbox with Redis/Socket.IO to observe post-eviction redemption.

**Local next step:** Issue a ticket, remove the member, redeem the ticket within 60s and assert the handshake succeeds and joins org/member/staff rooms; after the fix it must answer UNAUTHORIZED.

## Work-order status change rewrites a closed, cancelled or resolved request without the reopen guard

**Fingerprint:** `workorders.request-status.derived-terminal-bypass`

**Claimed root cause:** syncRequestStatus writes maintenance_requests.status directly, outside the request status machine, without checking terminal/closed state, actor, reason, version or the reopen window.

**Trace:**

- `apps/api/src/modules/work-orders/routes.ts:140` — Technician status route.
- `apps/api/src/modules/work-orders/service.ts:714` — Calls syncRequestStatus unconditionally.
- `apps/api/src/modules/work-orders/service.ts:1425` — Updates maintenance_requests.status with only the request id in the predicate.

**Blockers:**

- No sandbox/PostgreSQL to observe the derived rewrite of a terminal request.

**Local next step:** Create a request and live order, cancel the request, then as the assigned technician POST status in_progress; assert the request is rewritten without a reopen reason/window, and after the fix it is refused.
