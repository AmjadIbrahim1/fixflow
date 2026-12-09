# FixFlow Architecture Summary (security audit run 1)

**Product.** FixFlow is a multi-tenant maintenance and service-management SaaS for property managers, compounds and office buildings (`README.md:5-7`, `package.json:5`). A resident files a maintenance request with photos; operations staff triage it, split it into work orders, assign technicians or vendors, and track SLA; a completed job becomes an invoice that can be paid and voided. Roles are a global user identity plus a per-tenant membership carrying a system role: `org_admin`, `manager`, `technician`, `employee`, `resident`, `vendor` (`packages/shared/src/permissions.ts:204-240`, `docs/architecture/tenancy.md:8-14`). A request can also be raised on someone's behalf and an organization can be deleted (30-day purge). The demo subsystem can mint an anonymous 6-hour sandbox tenant.

**Principals and protected resources.** Lower-trust principals: anonymous visitor (register/login/reset, public org search, invitation preview/accept, demo sandbox, signed attachment/export links, health/docs), resident, technician, vendor portal user, manager, org admin, unauthenticated worker process (trusts Redis job payloads), and CI. Protected resources: cross-tenant rows, credentials and sessions, tenant configuration and roles, request/work-order evidence and photos, invoices/payments, exports, and SMTP/R2/DB credentials.

**Comparable baseline.** Source names REST+OpenAPI, shared-schema PostgreSQL RLS, Redis-backed opaque sessions, BullMQ, Socket.IO, R2/S3, and Render/Vercel as its ecosystem peers (`docs/decisions/0001`-`0006`, `README.md`). It does not name a product competitor. The accepted trade-off for this class is defense in depth: RLS is the database wall, and every service also carries an explicit tenant predicate because an owner/superuser connection bypasses RLS (`apps/api/src/lib/tenant-rows.ts:7-56`).

**Stack and deployment.** TypeScript/ESM (NodeNext), Node >=22, pnpm workspace. API: Express 5, Zod 3, Drizzle 0.38 + `pg`, PostgreSQL 17, Redis, BullMQ 6, Socket.IO 4, Argon2id, Pino, Sentry. Web: React 19, Vite 7, React Router 7, Tailwind 4, TanStack Query, Zustand, RHF/Zod, i18next. Worker: BullMQ consumers, SMTP/nodemailer/Resend, storage, sweeps. Three deployable processes: API (`apps/api/src/server.ts`), worker (`apps/worker/src/main.ts`), static web (`apps/web`, nginx prod image). Local compose runs Postgres on 5433 and Redis 6379; production compose publishes only the web port; Render runs API/worker images; Vercel serves the Vite build.

**Entry surfaces and important source-to-sink paths.**

- HTTP: `apps/api/src/app.ts:70-132` (request id, helmet/CORS/cookies, CSRF origin guard, 1 MB JSON/urlencoded), router `apps/api/src/routes/api.ts:133-409` (tenant-in-body rejection at `:138`), module routers under `apps/api/src/modules/*/routes.ts`; web client `apps/web/src/lib/api.ts:138-193`.
- Auth: `apps/api/src/modules/auth/routes.ts:39-177`; HMAC-signed HttpOnly cookie (`modules/auth/session-cookie.ts:58-107`); Redis session store (`modules/auth/session-store.ts`); login/reset/request rate limits (`apps/api/src/server.ts:60-97`, `lib/rate-limiter.ts`).
- Tenant resources: properties, assets, maintenance requests/comments/activity, work orders, attachments, vendors, preventive, billing, notifications, SLA, roles, reports/exports. Each mounts `requireTenant` and a module permission; services also filter by tenant (e.g. `maintenance/activity.ts:159-182`, `work-orders/service.ts:869-912`, `billing/service.ts:167-229`).
- Files: presigned upload then raw PUT; magic-byte allowlist (`lib/image-signature.ts:17-85`); local/R2 storage with path containment and HMAC signed URLs (`packages/shared/src/storage.ts:108-194`, `:219-282`); CSV/PDF exports escape or neutralize content (`packages/shared/src/csv.ts`, `modules/reports/pdf-layout.ts`); invoice PDF snapshot (`billing/invoice-pdf.ts`).
- Realtime: one-time 60 s ticket in Redis `GETDEL` (`realtime/tickets.ts:66-104`), handshake gate and server-derived rooms (`realtime/socket-server.ts:108-181`), cross-process emitter.
- Worker: BullMQ payload revalidation and tenant check, idempotent `(tenant,queue,jobId)` claim (`apps/worker/src/processor.ts:188-301`); mail adapters, exports, reminders, preventive sweep, tenant purge.
- Web: token pages, `next` restricted to same-origin paths, drafts in `localStorage`, signed image URLs; no `dangerouslySetInnerHTML`, `eval`, or `window.open` sink found.
- Deploy/CI: Dockerfiles run non-root, nginx template, compose, `render.yaml`, `vercel.json`, `.github/workflows` (CI and GHCR release).

**Trust boundaries and strongest source-visible control.**

1. Anonymous → HTTP: origin allowlist CSRF plus CORS allowlist; cookie is HttpOnly/SameSite=Lax/Secure-in-production.
2. Authenticated user → tenant data: signed session → active tenant membership → `requireTenant` → permission middleware → explicit tenant predicate → FORCE RLS keyed on `app.current_tenant`.
3. Per-tenant role → privilege: deny-wins aggregation, disabled roles contribute nothing, system roles immutable, role editor cannot grant/deny a permission it lacks, last-admin guard.
4. User → socket: single-use ticket, server-derived rooms, REST-visibility check for request rooms.
5. API/worker → job/broker: schema validation, tenant existence, idempotent claim; Redis is the implicit trust boundary.
6. Owner/operator → DB: `fixflow_app` is intended NOSUPERUSER/NOBYPASSRLS; discovery role is BYPASSRLS with SELECT on five tables (`packages/db/src/database-roles.ts`); app also checks the tenant explicitly.
7. Tenant → storage: signed HMAC links bound to key and expiry; storage key containment.
8. Build/CI → artifacts: lockfile, pinned actions in CI, non-root images.

**Controls that are deployment-dependent.** Actual DB role attributes/grants on Neon/Render, TLS/HSTS and the proxy hop count (`TRUST_PROXY_HOPS=1`), cookie `Secure` in production, real CORS origin, R2 bucket privacy/token scope, Resend verified sender, Sentry DSN, Redis network isolation/auth, and Chromium availability for PDF rendering. These require owner-observed validation, not assumption either way.

**Starting paths.** `apps/api/src/{app.ts,server.ts,routes,modules,middleware,lib,realtime,config}`, `apps/worker/src`, `apps/web/src`, `packages/{shared,db,contracts}/src`, `infrastructure`, `.github`, `render.yaml`, `vercel.json`, root manifests.

**Coverage gaps / prior runs.** No compatible prior `coverage-ledger.json` or `findings.json` exists in this output directory, so this run starts fresh and cannot claim exhaustive coverage. Source-only review; no OS-enforced sandbox is available on this Windows host (no per-process network or scratch-only enforcement; Docker daemon down), so target-controlled build/test execution is not used as audit evidence and decisive runtime facts stay `needs_validation`.

**Companion selection.** WEB-PROTOCOL-AND-AUTH (HTTP/auth/session boundaries), CLIENT-SIDE (React app, storage, socket client), DATA-ISOLATION-AND-LIFECYCLE (tenant/RLS/export/deletion), PROTOCOLS-RPC-AND-MESSAGING (Socket.IO + BullMQ), RESOURCE-EXHAUSTION-AND-AVAILABILITY (demo sandbox, uploads, queues, exports), CLOUD-AND-DEPLOYMENT (Docker/Render/Vercel/secret lifecycle), SUPPLY-CHAIN-AND-RELEASE (dependencies/CI/release), plus ordinary ATTACK-CLASSES blocks.
