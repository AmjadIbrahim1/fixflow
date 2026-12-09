# Fixflow — Final security audit (re-verification)

**Date:** 2026-12-07
**Auditor role:** senior application-security reviewer (defensive, authorized local environment only)
**Repository state audited:** `main` working tree (dirty: the §56/§57 remediation set, uncommitted)
**Environment used:** local development stack — API on `127.0.0.1:4000`, web dev server on `127.0.0.1:5173`, PostgreSQL 17 and Redis 7 in Docker, seeded demo tenant `nile-facilities`
**Not used:** production Render/Vercel/Neon/Upstash/R2 — no credentials, no authorization to probe external systems

> This report is an evidence-based re-verification, not a proof of security. It does not replace
> automated DAST/SAST or human review. No claim is made that the application is "100% secure".
> Prior reports (`docs/security-audit/run-1/`, `strix-run-1/`) are preserved unmodified and were
> treated as claims to re-test, not as proof.

---

## A. Executive summary and verified scope

### A.1 Verdict in one paragraph

The application layer is in materially better shape than the two prior audits found it. Every one
of the 22 source-level findings from run-1 and all 5 Strix findings now have their remediation
present in the current code, and the security-relevant regression suites pass. Live probes in this
session re-confirmed the important properties: the permission matrix restricts each role correctly,
cross-tenant reads return `404`, a technician cannot edit or comment on another member's request,
session replay after logout fails, the demo quota holds at exactly its ceiling under parallel
writes, forged `X-Forwarded-For` no longer resets rate limits, and uploads reject content that
does not match its declared image type. The Playwright E2E suite (9 journeys, including two
tenant-isolation tests) passes.

The launch blockers that remain are **deployment and process**, not application logic: production
web builds still publish source maps containing original TypeScript; the public web origin has no
CSP/HSTS declared in the repository; CI does not audit dependencies and pins actions to floating
tags; there is no backup/PITR runbook; and two findings from this session are new and real
(public unauthenticated `/health/queues`, and the `fixflow_discovery` role is configured for
row-level-security bypass that the local role does not actually have — a deployment fact that must
be verified).

### A.2 Verified scope

| Layer                                  | Verified how                                                             |
| -------------------------------------- | ------------------------------------------------------------------------ |
| API (Express 5.3)                      | Source review + live HTTP probes on 127.0.0.1:4000                       |
| Web (React 19 + Vite)                  | Source + built `dist` + Playwright E2E                                   |
| Database (PostgreSQL 17)               | Live SQL as `fixflow_app` / `fixflow_owner`                              |
| Redis (sessions, queues, limiters)     | Live via limiters, health, and key inspection                            |
| Worker (BullMQ)                        | Source review; not executed in this pass (no worker process was started) |
| Realtime (Socket.IO)                   | Integration suite + source review, not a live socket from a browser      |
| Hosting config (Render/Vercel/compose) | Repository configuration only — **NOT VERIFIED** in production           |

### A.3 NOT VERIFIED / N/A

- **Supabase RLS / service-role isolation / Supabase storage policies — N/A.** The product uses
  PostgreSQL RLS directly (`packages/db/src/database-roles.ts`, migrations 0003–0040) on Neon.
- **Hostinger VPS — N/A.** Production is Render + Vercel + Neon + Upstash + R2.
- **Production TLS/HSTS/CSP as actually served, Neon PITR window, R2 ACL/lifecycle, Cloudflare WAF,
  Resend/Sentry account state — NOT VERIFIED.** All are external and require owner access.
- **Worker runtime behaviour, scheduled sweeps under real load, multi-instance Redis-adapter
  eviction — NOT VERIFIED** beyond the integration suites.
- **Emailed-token happy path through a real inbox — NOT VERIFIED** (demo mode has no readable mail
  sink); invalid/used/expired handling is covered by tests.

---

## B. Critical and high risks first

There is **no Critical and no High finding in application code that is demonstrably exploitable**.
The four npm "critical" advisories are devDependencies. The three "high" production advisories are
assessed in C.5; none is reachable today.

| #   | Severity                  | Finding                                                                                                                                                                                                                               | Confidence                                    |
| --- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| F1  | **Medium**                | Production web build publishes source maps with original TypeScript (65 files, 7.7 MB)                                                                                                                                                | High — measured                               |
| F2  | **Medium**                | Public web origin has no CSP/HSTS/XFO/Referrer-Policy declared in the repo                                                                                                                                                            | High — config read                            |
| F3  | **Medium**                | CI has no dependency audit, no Dependabot, and 12 `uses:` lines on floating `@v4` tags                                                                                                                                                | High — config read                            |
| F4  | **Medium (ops)**          | No documented backup/PITR configuration or restore drill for the production database                                                                                                                                                  | High — absent                                 |
| F5  | **Low**                   | Unauthenticated `/health/queues` exposes queue names, failed counts, threshold                                                                                                                                                        | High — live 200                               |
| F6  | **Low**                   | Export/PDF routes have no rate limiter (PDF concurrency capped at 2, FIFO unbounded)                                                                                                                                                  | High — source                                 |
| F7  | **Low**                   | Self-hosted prod compose lacks `read_only`, `cap_drop`, `no-new-privileges`, limits                                                                                                                                                   | High — config read                            |
| F8  | **Low / deployment fact** | `fixflow_discovery` is _configured_ with `BYPASSRLS` when a password is supplied, but the local role has `rolbypassrls = f`; if production matches the code, cross-tenant discovery queries fail closed (functional risk, not a leak) | Medium — local DB verified, prod NOT VERIFIED |

Why not higher: F1 leaks client code and internal comments but **no server secret** (client bundle
re-scanned: only `SENTRY_DSN`, public by design). F2 needs an injection primitive to matter, and no
HTML sink exists (`0` `dangerouslySetInnerHTML` in app code). F3/F4 are process gaps. F8 is a
deployment mismatch, not a demonstrated vulnerability.

---

## C. Findings by checklist item (all 12, none skipped)

Legend: **PASS** · **PARTIAL** · **FAIL** · **N/A** · **NOT VERIFIED**

### C.1 Secrets — **PARTIAL**

| Sub-check                  | Result   | Evidence                                                                                                                                                                               |
| -------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hardcoded secrets          | PASS     | Only `DEVELOPMENT_ROLE_PASSWORD`, refused when `production === true` (`packages/db/src/database-roles.ts:31,75`)                                                                       |
| Git history                | PASS     | Pattern scan of all refs: **0** matches; no `.env` ever committed; only `.env.example` tracked                                                                                         |
| `.env` handling            | PASS     | `.gitignore:11-13`; `.env.example` un-ignored                                                                                                                                          |
| Client bundle              | PASS     | Fresh scan of `apps/web/dist/assets/*.js`: no `SESSION_SECRET`, `DATABASE_URL`, `R2_SECRET`, `RESEND_API_KEY`, `APP_ROLE_PASSWORD`                                                     |
| Placeholder refusal        | PASS     | `env.ts` `PLACEHOLDER_SECRETS` (9 entries incl. both published templates); worker has its own set (`worker/src/main.ts:91`); `env.security.test.ts` 5/5 pass                           |
| Log redaction              | PASS     | Pino redact (`lib/logger.ts:103`, `worker/src/logger.ts:31`); production 500 is generic                                                                                                |
| **Production source maps** | **FAIL** | `apps/web/vite.config.ts:91` `sourcemap: true`; 65 maps / 7.7 MB / 57 with original `/src/` TypeScript. API emits 230 maps but serves no static files (no `express.static`/`sendFile`) |
| Rotation                   | PARTIAL  | Session-secret rotation documented as sign-out-everyone; no procedure for R2/Resend/Neon keys                                                                                          |

**F1 — Source-map disclosure.** CWE-540 · OWASP A05:2021 · Medium / High confidence.
Impact: full client source reconstruction — route map, API usage, internal security comments. No server
secret. Vercel serves `apps/web/dist` (`vercel.json:6`), so the `.map` files are fetchable.
Fix: `sourcemap: mode === 'production' ? false : true` (or `'hidden'` + Sentry upload with
`filesToDeleteAfterUpload`). Verify: `find apps/web/dist -name '*.map' | wc -l` → `0`.

### C.2 Data — **PASS**

Live query as `fixflow_app`: 42 public tables, **36 with RLS enabled, 36 forced, 39 policies**,
`rolsuper = f`, `rolbypassrls = f`. The 6 tables without RLS are user/global-scoped
(`auth_tokens`, `notification_preferences`, `organization_directory`, `permissions`, `slug_history`,
`users`) — `tenant-rls.integration.test.ts` asserts "no tenant-owned table without an isolating
policy" (12/12 pass). Zero `sql.identifier`/`sql.raw`/`sql.unsafe` anywhere; zero `SECURITY DEFINER`
functions; injection probes rejected by Zod. Cross-tenant live probes: `404` on requests, properties,
exports, dashboard.

**Observation (not a finding):** `auth_tokens` and `notification_preferences` carry no tenant column
and the app role has table-level SELECT on them. No endpoint exposes them by arbitrary id — token
lookup is by SHA-256 hash of a token the caller already holds — so this is not reachable. Recorded
for the owner because the global-table boundary is where a future feature could leak.

### C.3 Auth — **PASS**

Session created fresh on login (`service.ts:503`, no fixation), HMAC + 256-bit id, `SET … XX` touch
refuses resurrection (`session-store.ts:188-193`, regression test at `session-store.test.ts:131`),
cookie `HttpOnly`/`SameSite=Lax`/`Secure` in production, reset token atomic single-use claim
(`service.ts:776-789`) then `destroyAllForUser` + `evictUser`. Live: logout then cookie replay →
`401`; forged HMAC → `401`; second logout → `204`; tenant switch to a foreign tenant →
`409 SINGLE_MEMBERSHIP`. No OAuth exists (N/A). TOTP MFA absent — a product decision, not a defect
(owner action G.3).

### C.4 Input / API — **PASS**

1 MB JSON limit verified live (`413`), 6 MB raw only on the upload route; `.strict()` schemas
(mass-assignment sweep clean); XSS: no HTML sink; CSRF: `originGuard` before body parsers + Lax
cookie, live `403 CSRF_ORIGIN_REJECTED`; SSRF: no outbound fetch/axios/got, PDF uses
`page.setContent` with JS disabled and no `goto`; error leakage: prod 500 generic; mutations off GET.
**Webhooks: N/A, none exist** (invoices record manual payments; no PSP integration).

### C.5 Supply chain — **FAIL**

`pnpm audit --prod`: **5** (3 high, 1 moderate, 1 low). `pnpm audit` all: **53** (12 high, 4 critical,
32 moderate, 5 low). Production assessment:

1. `drizzle-orm 0.38.4` (<0.45.2, identifier SQLi) — **not reachable**: 0 identifier/raw/unsafe uses.
2. `zod 3.25.76` (<4.6.6, array memory exhaustion) — advisory describes 4.x `$ZodArray`; 3.x
   applicability **uncertain**; request arrays are bounded (grants ≤ catalogue, lines ≤ 100,
   tasks ≤ 50) and 1 MB body caps elements. Plan the v4 migration.
3. `ws 8.21.3` (<8.23.0) — present only via **devDependency** `socket.io-client` in the API and in
   the web graph where `engine.io-client`'s `browser` field swaps it for browser WebSocket (no `ws`
   internals in the bundle). API server side uses `ws 8.23.1`. Low exposure; still bump.
4. `i18next 25.10.10` (moderate) — static bundled resources, not attacker input.
5. `minimatch` (low) — build-time.

**F3:** no `pnpm audit` step, no `dependency-review-action`, no Dependabot/Renovate, and
`actions/checkout@v4`, `actions/setup-node@v4`, `actions/upload-artifact@v4` appear 12× by tag
(`.github/workflows/ci.yml:27,33,73,115,121,147,153,169,175,237,243,293`). No CodeQL. Fix: audit job
at `--audit-level=high`, Dependabot for npm + actions, pin by SHA. Verify: a downgraded package
fails the job.

### C.6 Abuse prevention — **PARTIAL**

| Control                 | Limit                                                                        | Live result                                           |
| ----------------------- | ---------------------------------------------------------------------------- | ----------------------------------------------------- |
| Login (socket + email)  | 10 / 15 min                                                                  | 10 × 401 then `429`, `Retry-After: 900`               |
| Login with rotating XFF | same bucket                                                                  | 10 × 401 then 3 × 429 (bypass fixed)                  |
| Registration            | 5 / h / socket                                                               | previously 5 × 201 then 429                           |
| Reset mail              | 5 / 15 min + 60 s throttle                                                   | source + call-site test                               |
| Demo sandbox (socket)   | 3 / h                                                                        | 3 × 201 then `429` despite rotating XFF               |
| Demo request quota      | 25 / tenant                                                                  | **5 parallel at 23/25 → exactly 25** (invariant held) |
| Request create          | 5 / min / member                                                             | live `429 RATE_LIMITED`                               |
| Body size               | 1 MB; 6 MB raw upload                                                        | `413`                                                 |
| Expensive ops           | PDF concurrency 2, 20 s timeout, 1 000 rows; CSV 100 000 rows, larger queued | source                                                |

**F6:** `reports/routes.ts:134-189` — no limiter on exports; a PDF queue of unbounded depth can hold
connections. Fix: a per-membership limiter (e.g. 10/min). Verify: 11 rapid PDF exports → 429.

### C.7 Browser / network — **PARTIAL**

API (live): CSP, `nosniff`, `X-Frame-Options`, `Referrer-Policy`; HSTS only in production (by design);
CORS allow-list with credentials, never `*`; foreign preflight gets no allow-origin.
**F2:** `vercel.json` has only `rewrites`; `nginx.conf.template` sets `nosniff`/`XFO`/`Referrer`/
`Permissions-Policy` but **no CSP and no HSTS**; `index.html` has no meta CSP. Vercel platform
defaults **NOT VERIFIED**. Fix: a `headers` block on `/(.*)` with CSP + HSTS + XFO + Referrer, and
the same in nginx.

### C.8 Uploads — **PASS**

Live: valid 1×1 PNG → `200`; HTML bytes declared as PNG → `400 INVALID_FILE_TYPE`; oversize presign
→ `400 VALIDATION_ERROR`; unknown key → `403`; `../` traversal → `404`. Magic-byte allow-list
(PNG/JPEG/WebP), declared-type match, 5 MB cap, 5-per-request cap counted in-transaction (`409`),
HMAC + expiry + `timingSafeEqual`, served `application/octet-stream` with `nosniff`, no SVG, no
static serving. Malware scanning: N/A for image-only authenticated uploads (note for future).

### C.9 Operations — **PARTIAL**

Containers non-root (`USER node`, `USER nginx`); only the web port is published; Sentry + `/health/live`

- `/health/ready` (DB + Redis); logs redacted. **F5:** `/health/queues` public and unthrottled (live
  `200` with queue names/failed counts/threshold). **F4:** no backup/PITR/restore step in
  `docs/deployment/`; no restore drill. **F7:** compose has no `read_only`/`cap_drop`/
  `no-new-privileges`/`pids_limit`/`mem_limit`. Base images float. Hostinger N/A; Cloudflare NOT
  VERIFIED. **F8:** discovery role mismatch — code grants `BYPASSRLS` when
  `DISCOVERY_ROLE_PASSWORD` is set (`database-roles.ts:117`), but the local `fixflow_discovery` has
  `rolbypassrls = f`; production `DATABASE_URL_DISCOVERY` is a `sync: false` Render value. If prod
  matches the code, the discovery queries (`findReminderTargets`, `listActiveTenantIds`) see nothing
  and reminders/preventive sweeps silently do less — a functional risk, **not a data leak**. Owner
  must check the deployed role attributes.

### C.10 Business logic — **PASS**

IDOR/BOLA: cross-tenant `404`; technician PATCH on a foreign request → `403`; technician comment on a
foreign request → `403`; technician reading detail → `200` (by design: staff visibility). Resident
closing a request → `403`. Mass assignment rejected. Invoice totals server-side. Privilege: sole
admin self-demote → `409 LAST_ADMIN`; reactivation checks every retained role; invitation accept
replaces grants. Impersonation: N/A (feature absent). Payment entitlement: N/A (no PSP). Duplicate
processing: N/A (no webhooks); the job claim (`claimProcessedJob`, `onConflictDoNothing`) is the
equivalent control and its 12 integration tests pass. Data deletion: soft delete + retention sweep;
**no end-user erasure flow** — a product/legal decision (G.3).

### C.11 Multi-tenancy — **PASS**

Tenant context from membership, not from the request body (`TENANT_IN_BODY` rejects a body tenant);
`withTenant` sets `app.current_tenant` and RLS is forced on all tenant tables; nested routers scope
by `:organizationId` as a _scope_, never a permission. Job payloads carry `tenantId` and the worker
opens `withTenant` per job (`main.ts:570,770,791`); the only cross-tenant reads use the discovery
role against 5 named tables with SELECT-only grants (`database-roles.ts:157-167`), and every
per-tenant write goes back through the app role. Storage keys are prefixed by tenant
(`exports/<tenantId>/…`) and signed links are the only access path. Live: tenant switch foreign →
`409`; cross-tenant paths → `404`; realtime suite proves one tenant's events never reach another's
socket.

### C.12 Concurrency and consistency — **PASS**

Advisory locks are exactly where the invariants are: `fixflow.category_tree:<tenant>` (tree edits),
`fixflow.demo_quota:<tenant>` (quota count+insert), `fixflow.org_admins:<tenant>` (last-admin),
`fixflow.organization_slug` (rename **and** create-history check). CAS (`version` predicate) on
request update/status, preventive update, derived request status, invoice issue. Preventive scan:
`for update skip locked` + unique `(tenant, schedule, cycle_due_at)` + per-tenant error isolation.
Job idempotency: unique claim row, `onConflictDoNothing`, deterministic `jobId`s, dead-letter queue.
Live: mutual category re-parent → one `200` one `400`, **no cycle**; 5 parallel creates at quota-2 →
exactly the cap; sole-admin demote → `LAST_ADMIN`.

---

## D. Previous findings verification matrix

### D.1 run-1 (22 findings, 2026-12-06)

| #   | Finding                                      | Status                                  | Evidence in current code                                                                                                                                                                    |
| --- | -------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Production template secret not denied        | **FIXED**                               | `env.ts` 9-entry set incl. both templates; worker set at `main.ts:91`; `env.security.test.ts` 5/5                                                                                           |
| 2   | Category re-parent race                      | **FIXED**                               | `categories/service.ts:176-180` per-tenant advisory lock; live mutual re-parent → no cycle                                                                                                  |
| 3   | Disabled/ancestor-disabled category accepted | **FIXED**                               | `maintenance/service.ts:1075-1103` walks ancestor chain                                                                                                                                     |
| 4   | Invoice PDF holds DB transaction             | **FIXED**                               | `billing/service.ts:392-405` renders outside, short second tx with version lock                                                                                                             |
| 5   | Invitation/approval appoints beyond actor    | **FIXED**                               | `invitations/service.ts:166,217`; `memberships/service.ts:548,976`                                                                                                                          |
| 6   | Suspended member rejoins with roles          | **FIXED**                               | `memberships/service.ts:350-364` refuses suspended self-join                                                                                                                                |
| 7   | Settings PATCH erases sandbox marker         | **FIXED**                               | `mergeOrganizationSettings` preserves unknown keys (`organization-settings.ts:131-139`); unit test asserts                                                                                  |
| 8   | Purge orphans issued invoice PDFs            | **FIXED**                               | `cleanup.ts:195-204` includes `invoices.issuedPdfKey`                                                                                                                                       |
| 9   | Session touch resurrects destroyed session   | **FIXED**                               | `session-store.ts:188-193` `SET … XX`; regression test `:131`; live logout replay → 401                                                                                                     |
| 10  | Role matrix removal unchecked                | **FIXED**                               | `roles/service.ts:224-240` authorizes union of old+new                                                                                                                                      |
| 11  | Technician edits any request                 | **FIXED**                               | `maintenance/service.ts:930-939` `assertCanWriteRequest`; live foreign PATCH → 403                                                                                                          |
| 12  | Slug-history/create race                     | **FIXED**                               | `organizations/service.ts:143-148` same lock as rename, inside tx                                                                                                                           |
| 13  | Stale preventive edit rewinds next_run_at    | **FIXED**                               | `preventive/service.ts:319-331` CAS + 409                                                                                                                                                   |
| 14  | Preventive update lacks CAS                  | **FIXED**                               | same                                                                                                                                                                                        |
| 15  | Soft-deleted property readable               | **REJECTED then re-scoped (by design)** | Detail is membership-readable (E31); the real defect — editing a deleted property — was fixed separately (`properties/service.ts:218-225`, `tenant-rows.ts:45-70`) and is live-verified 404 |
| 16  | Live socket keeps stale permissions          | **FIXED**                               | eviction on `memberships:726,855,908`, `roles` and `settings:225`; realtime suite                                                                                                           |
| 17  | Ticket survives revocation                   | **FIXED**                               | ticket carries `sessionId` (`tickets.ts:41-46`), handshake checks liveness (`socket-server.ts:130-135`)                                                                                     |
| 18  | lint-staged argv injection                   | **FIXED**                               | `lint-staged.config.mjs quote()` rejects quotes/control/leading `-`                                                                                                                         |
| 19  | Reopened SLA cannot escalate                 | **FIXED**                               | escalation rows deleted on reopen (`sla/service.ts:327-333,391-393`)                                                                                                                        |
| 20  | Draft crosses accounts                       | **FIXED**                               | `clearAllDrafts` on logout (`use-session.ts:6`), org-scoped key                                                                                                                             |
| 21  | Global auth-email claims unpruned            | **FIXED**                               | `worker/main.ts:741-745` `withoutTenant(pruneProcessedJobs…)`                                                                                                                               |
| 22  | Derived rewrite of terminal request          | **FIXED**                               | `work-orders/service.ts:1424-1450` terminal guards + status/version CAS                                                                                                                     |

**Regressions introduced by remediation:** none found. The one behavioural change worth recording is
that a technician may still _read_ another member's request detail (staff visibility) while write and
comment are refused — this matches the product's role intent and is asserted by the suite.

### D.2 Strix run-1 (5 findings, 2026-12-07)

| #   | Finding                                         | Status    | Re-verification                                                                               |
| --- | ----------------------------------------------- | --------- | --------------------------------------------------------------------------------------------- |
| 1   | Reactivation restores roles caller cannot grant | **FIXED** | `memberships/service.ts:974-978` loops every retained role through `assertAppointmentAllowed` |
| 2   | Login/register/reset XFF bypass                 | **FIXED** | `limiter-address.ts` socket key; **live: 10×401 then 429 with rotating XFF**                  |
| 3   | Demo sandbox XFF bypass                         | **FIXED** | same helper; **live: 3×201 then 429**                                                         |
| 4   | Demo quota overshoot under parallel creates     | **FIXED** | advisory lock; **live: 5 parallel at 23/25 → exactly 25**                                     |
| 5   | Socket survives logout                          | **FIXED** | `auth/service.ts:544` evicts after destroy; ticket liveness gate                              |

### D.3 Previously "PASS" items that changed nothing but were re-tested

Tenant isolation (RLS suite 12/12, E2E isolation 2/2), permission matrix (live 6 roles × 9 endpoints,
correct boundaries), uploads (live 4 cases), session replay (live), CSRF/body/CORS (live). No prior
PASS was assumed; each was re-executed.

---

## E. Prioritized remediation tasks

| Priority | Task                                                                                                                                | Effort          | Closes       |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------- | --------------- | ------------ |
| **P0**   | `sourcemap: false` (or hidden + Sentry upload) for production; redeploy web                                                         | 15 min          | F1           |
| **P0**   | `vercel.json` `headers` block: CSP, HSTS, XFO, Referrer-Policy; mirror in nginx template                                            | 1 h             | F2           |
| **P0**   | Confirm Neon PITR for the current plan; write and run one restore drill                                                             | 2–4 h           | F4           |
| **P1**   | CI: `pnpm audit --prod --audit-level=high`, Dependabot (npm + actions), pin actions by SHA                                          | 2 h             | F3           |
| **P1**   | Authenticate or unmount `/health/queues`                                                                                            | 30 min          | F5           |
| **P1**   | Verify deployed `fixflow_discovery` attributes; if `NOBYPASSRLS`, set the password path so the role matches `database-roles.ts:117` | 30 min + deploy | F8           |
| **P2**   | Rate limiter on exports/PDF routes                                                                                                  | 1 h             | F6           |
| **P2**   | Compose hardening: `read_only`, `tmpfs`, `cap_drop: ALL`, `no-new-privileges`, `pids_limit`, `mem_limit`                            | 1 h             | F7           |
| **P2**   | Bump `drizzle-orm` ≥0.45.2, `ws` ≥8.23.0, `i18next` ≥26.3.4; schedule zod 4                                                         | 1 day           | C.5          |
| **P3**   | Pin Node request/headers timeouts; credential-rotation doc; decide MFA and account-erasure scope                                    | 1 day           | C.3/C.4/C.10 |

---

## F. Tests performed with actual commands and results

### F.1 Automated suites (executed this session)

| Command                                                                                                                        | Result                                                                |
| ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| `npx vitest run test/security.test.ts src/modules/auth/session-store.test.ts src/realtime/tickets.test.ts`                     | **23 passed**                                                         |
| `npx vitest run src/modules/memberships/members.integration.test.ts src/modules/memberships/routes.integration.test.ts`        | **22 passed**                                                         |
| `npx vitest run src/modules/invitations/invitations.integration.test.ts`                                                       | **13 passed**                                                         |
| `npx vitest run src/modules/properties/properties.integration.test.ts src/modules/attachments/attachments.integration.test.ts` | **22 passed**                                                         |
| `npx vitest run src/modules/auth/service.integration.test.ts`                                                                  | **27 passed**                                                         |
| `npx vitest run src/modules/work-orders/… src/modules/sla/… src/modules/categories/…`                                          | **37 passed**                                                         |
| `npx vitest run src/modules/billing/billing.integration.test.ts`                                                               | **14 passed**                                                         |
| `npx vitest run src/modules/preventive/… src/realtime/realtime.integration.test.ts`                                            | **10 passed** (5 + 5)                                                 |
| `npx vitest run src/config/env.security.test.ts`                                                                               | **5 passed**                                                          |
| `packages/db`: `tenant-rls.integration.test.ts`                                                                                | **12 passed**                                                         |
| `packages/db`: `jobs.integration.test.ts`                                                                                      | **12 passed**                                                         |
| `npx playwright test` (chromium, 3 spec files)                                                                                 | **9 passed** — incl. API boundary + browser boundary tenant isolation |
| `pnpm --filter @fixflow/api --filter @fixflow/db --filter @fixflow/web typecheck`                                              | **Done** (3/3)                                                        |
| `npx knip`                                                                                                                     | **exit 0**                                                            |

### F.2 Live probes (this session, local stack)

| Probe                                                                  | Result                                                                                                                                                                            |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Role matrix, 6 roles × 9 endpoints                                     | admin 200/200/200/200/…; manager 403 on members/roles; tech/resident/vendor/employee 403 on members/roles, 200 on properties/requests/exports, 403 on dashboard/invoices/policies |
| Cross-tenant requests/properties/exports/dashboard                     | **404 NOT_FOUND** on all four                                                                                                                                                     |
| Resident dashboard / invoices                                          | **403** both                                                                                                                                                                      |
| Resident export                                                        | `200`, **1 row** (own only)                                                                                                                                                       |
| Technician PATCH foreign request                                       | **403 FORBIDDEN**                                                                                                                                                                 |
| Technician comment foreign request                                     | **403 FORBIDDEN**                                                                                                                                                                 |
| Resident close request                                                 | **403 FORBIDDEN**                                                                                                                                                                 |
| Login, rotating `X-Forwarded-For`                                      | `401×10, 429×3`                                                                                                                                                                   |
| Demo sandbox, rotating XFF                                             | `201×3, 429×2`                                                                                                                                                                    |
| 429 headers                                                            | `Retry-After: 900`                                                                                                                                                                |
| Demo quota, 5 parallel at 23/25                                        | `201, 429, 429, 201, 429` → final count **25**                                                                                                                                    |
| Sole-admin self-demote                                                 | **409 LAST_ADMIN**                                                                                                                                                                |
| Mutual category re-parent                                              | one `200`, one `400`; **no cycle**                                                                                                                                                |
| Upload: valid PNG / HTML-as-PNG / oversize / bad signature / traversal | `200` / `400` / `400` / `403` / `404`                                                                                                                                             |
| Logout then cookie replay                                              | `204` then **401**                                                                                                                                                                |
| Forged cookie                                                          | **401**                                                                                                                                                                           |
| Tenant switch to foreign tenant                                        | **409 SINGLE_MEMBERSHIP**                                                                                                                                                         |
| `/health/queues` anonymous                                             | **200** (F5)                                                                                                                                                                      |
| API headers                                                            | CSP, nosniff, XFO, Referrer-Policy                                                                                                                                                |
| Foreign-origin POST                                                    | `403 CSRF_ORIGIN_REJECTED`                                                                                                                                                        |
| 1.2 MB JSON body                                                       | `413`                                                                                                                                                                             |
| RLS as `fixflow_app`                                                   | 36/36 enabled+forced, 39 policies, `rolsuper=f`, `rolbypassrls=f`                                                                                                                 |
| Discovery role attributes                                              | `rolbypassrls = f` locally (F8)                                                                                                                                                   |
| `pnpm audit --prod` / `pnpm audit`                                     | 5 / 53                                                                                                                                                                            |
| Source maps                                                            | 65 files, 7.7 MB                                                                                                                                                                  |
| Client bundle secret scan                                              | clean                                                                                                                                                                             |
| Git history secret scan                                                | 0                                                                                                                                                                                 |

### F.3 Not attempted / blocked

- **Worker process** was not started, so no live BullMQ sweep was observed; its logic is covered by
  the db jobs suite and source review.
- **Production** was not contacted; one earlier unauthenticated `HEAD` to the public health URL
  returned `404` and probing stopped there.
- **Real-inbox token flows** not exercised (no mail sink).
- **Per-package full runs** were not repeated; the suites above are the security-relevant subset and
  all passed. Earlier full-run totals from §56.4/§57.6 are not re-asserted here.

### F.4 Test-induced side effects (recorded)

- My IDOR probe overwrote the title of demo request `REQ-000017`; **restored** to
  `IDOR ownership probe` via the API and verified in the DB.
- Limiter keys created by the probes were cleared from **local** Redis (`rl:*`) twice, as in §57.5.
  This is a local-development action only.
- Probe-created sandbox tenants (`sandbox-…`) and a handful of `seed`/`race` rows exist in the local
  demo DB from the quota probes; they are local seed data, not production.

---

## G. Unknowns and required manual checks

1. **Production edge behaviour** — what Vercel/Render actually serve for CSP/HSTS; one authorized
   `curl -I` after the F2 fix settles it.
2. **Neon PITR window** for the current plan; **R2** ACL/versioning/lifecycle; **Cloudflare** WAF/DNS.
3. **Deployed `fixflow_discovery` attributes** (F8) — compare with `database-roles.ts:117`.
4. **MFA** — absent; recommend TOTP for `org_admin` before real tenant data.
5. **Account erasure / data-export request handling** — no self-service flow.
6. **Real-inbox token flows** — happy path for invitation/reset/verification.
7. **Worker sweeps under sustained load and multi-instance Redis-adapter eviction** — untested.
8. **Human review** — this document does not replace it, and no DAST runs in CI.

---

## H. Launch decision

# **CONDITIONAL**

**Not BLOCKED.** No Critical or High vulnerability is reachable in production application code. All
27 prior findings are remediated and re-verified in code and (for the security-relevant subset) by
live probe and regression suite. Tenant isolation is enforced twice and demonstrated live and in
E2E. The abuse controls hold their boundaries even against forged headers and parallel writes.

**Not READY FOR REVIEW** until four cheap conditions are met:

1. Stop publishing source maps (F1).
2. Declare CSP + HSTS on the web origin (F2).
3. Put dependency auditing and SHA-pinned actions in CI (F3).
4. Confirm and test database recovery (F4), and verify the deployed discovery role (F8).

After those, the state is **READY FOR REVIEW** — ready for a human penetration test and a staged
rollout. Two facts remain true afterwards: there is no MFA, and no automated DAST in CI, so a future
regression of the class Strix found would be caught only where a test exists.

**What this decision is based on:** source inspection of the current working tree, live HTTP/SQL
probes against the authorized local stack, and executed regression/E2E suites. It is **not** based
on production observation, and it is not a claim that the system is secure in every configuration.

---

## I. Documentation update

This file is the durable record for this audit. It does not modify or replace
`docs/security-audit/run-1/` or `docs/security-audit/strix-run-1/`, which remain byte-identical
evidence of their runs. `project.md` gains §58 summarizing this audit and pointing here.
