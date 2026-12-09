# FixFlow security audit — run 1

**Profile:** standard · **Scope:** whole application (`apps`, `packages`, `infrastructure`, CI, deployment config) · **Budget:** none set · **Source ref:** `2fcc55e7401f7b8ce7f69d0fcb46bcb218ec16f0` · **Worktree:** clean except the installed skill directory.

**Execution policy:** source-and-local-only. No OS-enforced sandbox is available on this host (no per-process network or scratch-only enforcement; Docker daemon down), so no target-controlled build, test, server, browser or fixture was used as audit evidence. Decisive runtime facts are `needs_validation`.

**Prior runs:** none compatible. **Deferred / out of scope:** none; the final coverage critic accepted no remaining unit. This is a single standard pass, not proof that the codebase is exhaustive of all vulnerabilities.

## Security posture

The core boundary design is unusually strong for its class: membership reloaded on every request, deny-wins permissions, FORCE RLS on every tenant table, composite tenant FKs, fail-closed CSRF/CORS/session/rate-limit behaviour, HMAC signed links, escaped PDF/CSV output, and non-root containers. The confirmed findings are concentrated in **privilege delegation** (role matrix replacement and invitation/approval appointment), one **build-time code execution** path (lint-staged quoting), one **SLA lifecycle** defect, and several **lifecycle/concurrency** defects. No unauthenticated cross-tenant read/write or credential bypass was confirmed.

## Confirmed findings

| Severity | Title                                                                                           | Boundary                          | Observed result                                                                                                                                        |
| -------- | ----------------------------------------------------------------------------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| low      | Request create/edit accepts disabled or ancestor-disabled maintenance categories                | create insert                     | Source-established: requireCategory returns the disabled row because its WHERE omits is_disabled; create writes the category and priority and resolves |
| high     | Invitation and approval paths can appoint roles beyond the actor's permissions                  | approve                           | Source-established: invitation create calls requireManage and findRoleById only, accept inserts member_roles, and approve resolves the role then inser |
| low      | Sandbox expiry marker is deleted by any organization settings PATCH                             | listExpiredSandboxOrganizationIds | Source-established: the PATCH writes only the four typed keys, so settings.sandbox is gone and the sweep matches no row.                               |
| high     | Role matrix replacement deletes grants the editor does not hold                                 | replacement transaction           | Source-established (no target execution): update authorizes only input.grants, deletes every role_permissions row, inserts the submitted set, and writ |
| low      | Preventive schedule update lacks compare-and-set, so a concurrent planner edit is silently lost | UPDATE                            | Source-established: both UPDATEs match because the WHERE lacks version; the later commit wins and version becomes 2.                                   |
| high     | Staged filename can inject prettier arguments through lint-staged's string-argv parsing         | loadPlugins                       | Source-established: quote() emits a backslash-quote that string-argv treats as a closing quote, making --plugin=./evil.mjs a separate token that prett |
| medium   | Reopened SLA cycle cannot escalate because prior escalation rows block the reset ladder         | scanTenant                        | Source-established: the level insert conflicts, onConflictDoNothing returns no row, escalationLevel stays 0, and nextCheckAt is set to now+60s each pa |
| low      | Maintenance-request draft persists across accounts in localStorage                              | defaultValues                     | Source-established: RequestForm reads ff-draft:new-maintenance-request into defaultValues while logout never removes it.                               |
| low      | Global auth-email claims are never pruned by the tenant-scoped cleanup sweep                    | cleanup prune                     | Source-established: the tenant cleanup delete cannot see tenant_id NULL rows, and no code path prunes with an empty tenant context.                    |

### Request create/edit accepts disabled or ancestor-disabled maintenance categories

- **Fingerprint:** `apps/api/src/modules/maintenance/service.ts:requireCategory-disabled-category`
- **Severity:** low (likelihood medium, impact low, confidence high)
- **Lower-trust principal:** Authenticated resident or employee calling the tenant HTTP API directly.
- **Source:** Attacker holds request.create, given to residents and employees by default. A disabled category, or a live child of a disabled parent, exists and its id is known.
- **Trace:** `apps/api/src/modules/maintenance/routes.ts:69` → `apps/api/src/modules/maintenance/service.ts:309`
- **Result:** Source-established: requireCategory returns the disabled row because its WHERE omits is_disabled; create writes the category and priority and resolves its SLA.
- **Impact:** Mis-prioritizes and mis-times new work via a disabled category's priority/SLA; no privilege or data access.
- **Fix:** Load the tenant's live category rows inside the transaction and reject when the selected row or any ancestor is disabled, on both create and update; add regression tests for a disabled category and an ancestor-disabled child.

### Invitation and approval paths can appoint roles beyond the actor's permissions

- **Fingerprint:** `fixflow.invitations.appointment-role-grant-unbounded`
- **Severity:** high (likelihood medium, impact high, confidence high)
- **Lower-trust principal:** Delegated roster manager whose custom role contains only member.manage.
- **Source:** Actor holds member.manage but not the permissions of the chosen role.
- **Trace:** `apps/api/src/modules/invitations/routes.ts:42` → `apps/api/src/modules/memberships/service.ts:543`
- **Result:** Source-established: invitation create calls requireManage and findRoleById only, accept inserts member_roles, and approve resolves the role then inserts it without the replaceRoles grant check.
- **Impact:** Grants full tenant administration to a second account, bypassing the Q21 appointment control.
- **Fix:** Apply one appointment helper to invitation create/resend and approve that loads the chosen role's allow grants and requires every permission to be in actor.permissions, else 403 PERMISSION_NOT_HELD. Add regression tests for org_admin appointment by a member.manage-only actor.

### Sandbox expiry marker is deleted by any organization settings PATCH

- **Fingerprint:** `fixflow.sandbox-expiry.settings-merge-drops-marker`
- **Severity:** low (likelihood low, impact low, confidence high)
- **Lower-trust principal:** Anonymous demo visitor who signed in to the sandbox org_admin account.
- **Source:** DEMO_MODE is enabled so sandbox creation and sweep run. The sandbox visitor is org_admin and holds organization.manage.
- **Trace:** `apps/api/src/modules/demo/routes.ts:41` → `packages/db/src/cleanup.ts:169`
- **Result:** Source-established: the PATCH writes only the four typed keys, so settings.sandbox is gone and the sweep matches no row.
- **Impact:** The sandbox tenant outlives its TTL and consumes resources until manual cleanup.
- **Fix:** Preserve unknown settings keys when applying a patch (spread the raw object), or move sandbox expiry out of the mutable settings blob; add a regression test that a PATCH keeps settings.sandbox and the sweep still lists the tenant after expiry.

### Role matrix replacement deletes grants the editor does not hold

- **Fingerprint:** `fixflow:roles:update-matrix-removal-unchecked`
- **Severity:** high (likelihood medium, impact high, confidence high)
- **Lower-trust principal:** Delegated tenant role editor whose custom role contains only role.manage.
- **Source:** Actor holds role.manage but lacks a permission carried by the target role.
- **Trace:** `apps/api/src/modules/roles/routes.ts:104` → `apps/api/src/modules/roles/service.ts:236`
- **Result:** Source-established (no target execution): update authorizes only input.grants, deletes every role_permissions row, inserts the submitted set, and writes isDisabled without checking the old grants against the actor.
- **Impact:** Allows unauthorized removal or restoration of capabilities across the tenant authority model, including self-escalation via a deny removal or re-enable.
- **Fix:** Load the role's current grants inside the update transaction, require the actor to hold every permission in the union of old and new matrices, and treat isDisabled true->false as re-granting every carried permission. Add regression tests for omission, deny removal and re-enable.

### Preventive schedule update lacks compare-and-set, so a concurrent planner edit is silently lost

- **Fingerprint:** `preventive.update.missing-version-cas`
- **Severity:** low (likelihood medium, impact low, confidence high)
- **Lower-trust principal:** Planner holding preventive.manage editing a shared schedule concurrently.
- **Source:** Two planners read the same version before either commits.
- **Trace:** `apps/api/src/modules/preventive/routes.ts:78` → `apps/api/src/modules/preventive/service.ts:305`
- **Result:** Source-established: both UPDATEs match because the WHERE lacks version; the later commit wins and version becomes 2.
- **Impact:** One planner's pause or interval change is lost; no tenant boundary is crossed.
- **Fix:** Add eq(preventiveSchedules.version, existing.version) to the UPDATE and throw 409 STALE_VERSION when zero rows are written.

### Staged filename can inject prettier arguments through lint-staged's string-argv parsing

- **Fingerprint:** `repo/lint-staged-formatter-argument-injection`
- **Severity:** high (likelihood medium, impact high, confidence high)
- **Lower-trust principal:** Contributor who introduces a crafted filename and a companion module into a branch a developer later stages.
- **Source:** A developer stages and commits a file whose name contains a double quote and crafted --plugin= text. The checkout is on a POSIX filesystem that permits a quote in a filename.
- **Trace:** `.husky/pre-commit:1` → `node_modules/.pnpm/prettier@3.10.1/node_modules/prettier/index.mjs:19898`
- **Result:** Source-established: quote() emits a backslash-quote that string-argv treats as a closing quote, making --plugin=./evil.mjs a separate token that prettier dynamically imports.
- **Impact:** Prettier imports attacker JavaScript in the developer process at commit time, exposing workstation and release credentials.
- **Fix:** Do not build a shell-style command string from filenames. Reject names outside a safe charset or pass an argv array; add a regression test with quote/space/leading-dash filenames.

### Reopened SLA cycle cannot escalate because prior escalation rows block the reset ladder

- **Fingerprint:** `sla.escalation.reopen-cycle-dedupe`
- **Severity:** medium (likelihood medium, impact medium, confidence high)
- **Lower-trust principal:** Tenant member who can reopen a closed request.
- **Source:** The reopened instance already has an escalation row at the next level the new cycle reaches.
- **Trace:** `apps/api/src/modules/maintenance/service.ts:841` → `packages/db/src/sla-scan.ts:223`
- **Result:** Source-established: the level insert conflicts, onConflictDoNothing returns no row, escalationLevel stays 0, and nextCheckAt is set to now+60s each pass.
- **Impact:** The new cycle never notifies or raises priority, and the scanner churns every 60 seconds.
- **Fix:** Delete the instance's prior escalation rows inside the reopen transaction or add a cycle/reopen discriminator to the dedupe key; add a regression test that a reopened already-escalated request escalates again.

### Maintenance-request draft persists across accounts in localStorage

- **Fingerprint:** `web.form-draft.cross-account-persistence`
- **Severity:** low (likelihood medium, impact low, confidence high)
- **Lower-trust principal:** Second person using the same browser profile after the first signs out.
- **Source:** The first account types a request and leaves the dialog without submitting. A later account signs in on the same browser profile and opens the form.
- **Trace:** `apps/web/src/features/requests/request-form.tsx:99` → `apps/web/src/features/requests/request-form.tsx:83`
- **Result:** Source-established: RequestForm reads ff-draft:new-maintenance-request into defaultValues while logout never removes it.
- **Impact:** Discloses free-text request content and property/category ids to the next local account.
- **Fix:** Scope the draft key to user and tenant, and clear tenant-specific drafts on logout/account/organization change; add a shared-browser regression test.

### Global auth-email claims are never pruned by the tenant-scoped cleanup sweep

- **Fingerprint:** `worker.processed-jobs.global-claim-prune-gap`
- **Severity:** low (likelihood high, impact low, confidence high)
- **Lower-trust principal:** Any user triggering registration, password reset or email change creates another global claim.
- **Source:** Auth-email jobs have been processed and committed NULL-tenant claims.
- **Trace:** `apps/api/src/modules/auth/service.ts:1016` → `apps/worker/src/processors/cleanup.ts:75`
- **Result:** Source-established: the tenant cleanup delete cannot see tenant_id NULL rows, and no code path prunes with an empty tenant context.
- **Impact:** Unbounded but small rows; tenant cleanup cannot reclaim the space.
- **Fix:** Run a global retention sweep under withoutTenant (or a dedicated tenantless cleanup job) that prunes the auth-email scope; test that old NULL-tenant claims are deleted while tenant claims stay isolated.

## Needs validation

These are source-grounded leads whose decisive step needs a runtime or deployment observation. They are **not** confirmed vulnerabilities and carry no severity.

| Lead                                                                                               | Trace                                                      | Exact blocker                                                                                                    | Next bounded check                                                                                                                                                                                                                                                           |
| -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Production environment template's SESSION_SECRET is not in the placeholder denylist                | `infrastructure/compose/production.env.example:44`         | Source cannot establish whether a deployed API/worker actually uses the unmodified template value.               | Call loadEnv with replace-with-a-long-random-value and a valid base; it is accepted while the .env.example value is refused.                                                                                                                                                 |
| Concurrent category re-parents can commit a cycle or depth-4 node                                  | `apps/api/src/modules/categories/routes.ts:67`             | Commit outcome depends on a READ COMMITTED interleaving.                                                         | Seed roots A and B; concurrently PATCH A parentId=B and B parentId=A through two manager sessions; assert the final graph has no cycle, and repeat with a depth-4 scenario.                                                                                                  |
| Invoice PDF rendering holds a tenant DB transaction across Chromium                                | `apps/api/src/modules/billing/routes.ts:79`                | Starvation depends on Chromium launch/render duration, a runtime fact.                                           | With a local PostgreSQL and a delayed renderer stub, fire ten concurrent draft-invoice PDF requests, then a second-tenant query; observe pool checkout and the 10s timeout, then repeat with a fast renderer as the control.                                                 |
| Suspended member can rejoin and retain prior roles                                                 | `apps/api/src/modules/memberships/routes.ts:48`            | The self-restore variant requires an owner-observed tenant with joinApprovalRequired=false; the default is true. | Seed a tenant with open enrolment, a suspended membership and a retained org_admin role; call join and assert the row becomes active with org_admin permissions without reactivate.                                                                                          |
| Tenant purge leaves issued invoice PDF objects orphaned                                            | `apps/api/src/modules/organizations/settings-routes.ts:82` | The deployed object store's lifecycle policy is not in the repository.                                           | With STORAGE_DRIVER=local and two dummy tenants, create an issued invoice PDF and an attachment, run the purge key list then purge rows; assert the attachment key is gone and invoices/<tenant>/<invoice>.pdf remains.                                                      |
| Session touch can recreate a destroyed session without re-indexing it                              | `apps/api/src/modules/auth/routes.ts:99`                   | No OS-enforced sandbox; the read-before-destroy/write-after-destroy interleaving was not executed against Redis. | With FakeRedis, pause getMe after read and before touch, run destroy/destroyAllForUser, then resume touch; assert the session key exists again while the user index no longer contains the id.                                                                               |
| Technician can edit or link any tenant maintenance request through the staff visibility predicate  | `apps/api/src/modules/maintenance/routes.ts:88`            | No sandbox/PostgreSQL to observe the unauthorized PATCH/related 200.                                             | Seed a tenant with a default technician and two requests owned by another member; PATCH one with priority/version and POST a related link; assert 200 today and 403/404 after the fix.                                                                                       |
| Slug-history check in organization create races the rename advisory lock                           | `apps/api/src/modules/organizations/routes.ts:40`          | The overlap depends on a concurrent commit interleaving.                                                         | Open rename A to 'new' and hold it uncommitted after inserting 'old' into slug_history; run create B's history check for 'old' before A commits; commit A then let B insert and commit; assert slug 'old' is live for B and historic for A and resolveSlug('old') returns B. |
| Stale preventive edit rewinds next_run_at and later makes the sweep retry a duplicate cycle        | `apps/api/src/modules/preventive/service.ts:286`           | Needs a deterministic interleaving of edit read, scan commit, stale edit write, and a later scan.                | Seed a due schedule; start an edit read then run the scan and commit; resume the stale edit; close the generated work order and run the scan again; assert the duplicate-cycle 23505 and the sweep abort under the current build.                                            |
| A live socket keeps stale staff permissions after a member is demoted                              | `apps/api/src/realtime/routes.ts:46`                       | No sandbox with Socket.IO/Redis to observe staff-room delivery after a role change.                              | Connect a technician socket, demote the membership, publish an internal comment and SLA breach; assert the same socket still receives both today and is evicted/refused after the fix.                                                                                       |
| A realtime ticket issued before removal remains redeemable and joins tenant and staff rooms        | `apps/api/src/realtime/routes.ts:40`                       | No sandbox with Redis/Socket.IO to observe post-eviction redemption.                                             | Issue a ticket, remove the member, redeem the ticket within 60s and assert the handshake succeeds and joins org/member/staff rooms; after the fix it must answer UNAUTHORIZED.                                                                                               |
| Work-order status change rewrites a closed, cancelled or resolved request without the reopen guard | `apps/api/src/modules/work-orders/routes.ts:140`           | No sandbox/PostgreSQL to observe the derived rewrite of a terminal request.                                      | Create a request and live order, cancel the request, then as the assigned technician POST status in_progress; assert the request is rewritten without a reopen reason/window, and after the fix it is refused.                                                               |

## Hardening notes and positive patterns

- The API logger, Sentry scrubber and browser telemetry strip bodies, cookies, query strings, emails and credential-shaped values; the worker logger is weaker and should be aligned.
- Exports carry the caller's resolved visibility to the worker and neutralize CSV formulas; PDF rendering escapes every value and disables JavaScript.
- The public directory projects only id/name/slug and deletion removes the directory row in the same transaction.
- Signed upload/download links are HMAC-bound to key and expiry, keys are server-built, and magic bytes must match the declared type.
- Session, ticket and rate-limit paths fail closed (401/503) rather than degrading to anonymous or allowing the attempt.
- Billing uses exact integer minor units with DB CHECKs and a payment trigger that re-sums under `FOR UPDATE`.
- Hardening: pin CI actions by SHA and images by digest; use `**/.env*` in `.dockerignore`; add edge HSTS/CSP; align the worker logger with the API scrubber; add an absolute session lifetime; separate the storage HMAC key from `SESSION_SECRET`.

## Coverage

- **33 units:** 15 covered, 18 candidate, 0 blocked, 0 deferred, 0 planned.
- Waves: 4 reconnaissance agents, 11 hunter assignments across 33 units in 3 waves, 6 coverage-critic passes, 6 candidate verifier passes and 2 independent final-record verifier passes.
- Final-clean critic returned `stop: true` with no missing units and no reassignments.
- Rejected records: 1 (see `findings.json`); they are not findings.

**Limits:** one standard pass on one source ref; no runtime execution; deployment controls (TLS/HSTS, proxy hops, R2 bucket policy, Resend sender, Neon role attributes, Redis isolation, Sentry project) were not observable.

## Remediation applied after this report

The confirmed records and the clear source-level leads were fixed in the same session; `project.md` §56.3 has the per-file table. Fixed fingerprints:

`fixflow:roles:update-matrix-removal-unchecked`, `fixflow.invitations.appointment-role-grant-unbounded`, `sla.escalation.reopen-cycle-dedupe`, `preventive.update.missing-version-cas`, `worker.processed-jobs.global-claim-prune-gap`, `web.form-draft.cross-account-persistence`, `repo/lint-staged-formatter-argument-injection`, `fixflow.sandbox-expiry.settings-merge-drops-marker`, `apps/api/src/modules/maintenance/service.ts:requireCategory-disabled-category`, `fixflow:auth:session-touch-resurrects-destroyed-session`, `fixflow.memberships.suspended-self-rejoin-retains-grants`, `maintenance.update-related.write-authz-isStaff`, `workorders.request-status.derived-terminal-bypass`, `realtime.ticket.revoked-membership-outstanding-ticket`, `realtime.socket.stale-permissions-after-role-change`, `fixflow.tenant-purge.issued-invoice-pdf-orphaned`, `apps/api/src/config/env.ts:session-secret-placeholder-denylist-incomplete`, `billing.invoice-pdf.render-holds-db-transaction-starves-pool`, `organizations.create.slug-history-race`, `apps/api/src/modules/categories/service.ts:reparent-tree-invariant-race`, `packages/db/preventive/cycle-unique-abort`.

Post-fix gates: typecheck ×7, lint ×7, `format:check`, `knip`, build ×7, shared 197, contracts 6, worker 94, web 319, API non-integration 260 plus the new session regression. The Docker-backed integration suites and Playwright e2e remain unrun because no Docker daemon is reachable; the 6 `harness-isolation` failures are that environment, not the product.
