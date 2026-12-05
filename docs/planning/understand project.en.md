# Understand Project — FixFlow

> **Sources:** `floor_plan.md` + your answers to the 100 questions
> **Date:** November 26, 2026
> **Purpose:** A single reference that captures my understanding of the project and your decisions, and flags the points that must be settled before implementation starts.

> **Reading the numbers (updated 2026-12-05):**
> This file's 100 answers are **U-1 … U-100**; every table below labels its first column `U #`.
> The 100 edge-case rulings live in `edgeCases.md` and are **E-1 … E-100**. A bare `Qn`
> means *this file's* answer (`U-n`): the same number in `edgeCases.md` is that file's own
> ruling, which is why Q18 can mean two different things without either document being
> wrong. Cross-document references must carry the `U-` / `E-` prefix.
>
> **Status:** the twelve open points in Section 2 were settled as the build started.
> `Plan.md` §0.1 (D1, D2, D4, D5) and §0.2 (R1–R26) are the binding record, and the
> parameters in `edgeCases.md` §15 were adopted in `Plan.md` §0.3. This file is the
> historical record of the answers, not the current decision log.


**Status markers used in the tables:**

| Marker | Meaning |
|---|---|
| ✅ | Consistent with the floor plan |
| 📈 | Addition beyond the MVP scope written in the floor plan |
| ⚠️ | Deviates from or conflicts with the floor plan or with another answer (details in Section 2) |
| ❓ | Open or needs clarification |

---

## 0. Executive Summary

**FixFlow** is a multi-tenant SaaS platform for maintenance management: a resident or employee reports an issue, the operations team reviews it and sets its priority, a technician or team picks up the work order, the system tracks the SLA and escalates overdue work, and the manager monitors performance from a dashboard.

**From your answers:**

- **Goal:** A portfolio project for job applications; the main audience is HR and recruiters.
- **Market:** Egypt only, so the UI defaults to Arabic.
- **Segments:** Property-management companies + residential compounds + office buildings.
- **Working mode:** Solo, full-time, with technical depth as the top priority.
- **Project size:** "Everything." This is larger than the MVP the floor plan recommends, so a clear phased plan is needed.
- **Technical foundation:** Modular monolith, Express 5, Drizzle, PostgreSQL on Neon, shared schema + RLS from the MVP, UUIDv7, Redis, Socket.IO, R2, Resend, Sentry.

**The most important points to settle before starting** (details in Section 2):

1. **tRPC** (Q61) conflicts with the REST, OpenAPI, and Swagger approach in the floor plan, and with your answers to Q60 and Q64.
2. **Session cookies** (Q80) combined with **Vercel + Render and no custom domain** (Q97, Q98) cause cross-site cookie problems.
3. **A user belonging to only one organization** (Q18) conflicts with the multi-organization identity model in the floor plan.
4. **Billing as a core feature** (Q14) together with "no currency needed" (Q78) and Stripe.
5. **Redux Toolkit** (Q45) and **TanStack Form** (Q54) instead of Zustand and React Hook Form.

---

## 1. My Understanding of the Project

### 1.1 The idea
- A resident or employee opens a maintenance request (property / building / unit / category) and attaches photos.
- A manager reviews the request and sets its priority, then **one or more work orders** are created for the request (Q21: a request can have multiple work orders).
- Assignment is **manual or automatic** based on category and workload (Q25), and a work order can be assigned to a **team** (Q26).
- The system calculates the **SLA** (response + resolution, running 24/7) and escalates overdue work with a notification and a priority increase (Q31, Q32, Q33).
- Closing is done by the requester or the manager (Q23).
- Every important event is recorded in the **activity timeline**; the audit log is deferred (Q75).

### 1.2 Roles
- Resident / Requester, Employee, Manager, Technician, **Vendor/Contractor (inside the MVP)**, Organization Admin, **Platform Admin**.
- Permissions: multi-role with custom permissions, plus a full UI for creating roles (Q12, Q19).
- Residents see only their own requests (Q20).

### 1.3 Architecture
- pnpm workspaces monorepo containing `apps/web`, `apps/api`, and `apps/worker` (the worker is a separate process).
- Modular monolith; module layers: Controller / Service / Repository.
- Tenancy: shared schema with `tenant_id` and mandatory RLS from the MVP.
- IDs are UUIDv7; migrations use drizzle-kit generate.

### 1.4 User experience
- Arabic + English, with **Arabic as the default**, the default theme is **light**, and RTL/LTR plus dark/light are all supported.
- Responsive web without a PWA; the technician UI is the same standard UI.
- shadcn/ui + Radix, Inter + IBM Plex Sans Arabic fonts, very light animation.
- A **Kanban** board for requests inside the MVP; the **calendar** view comes later.

---

## 2. Points Requiring a Decision

> **Settled (2026-12-05).** All five "must be settled" points were decided before Phase 1.
> The sections below are kept as the record of *why* each was open; this table is what a
> reader should trust.
>
> | Decision | Resolution | Binding record |
> |---|---|---|
> | D1 API style | REST + OpenAPI under `/api/v1`; no tRPC | `Plan.md` §0.1 |
> | D2 Auth & hosting | Server-side Redis sessions behind an opaque `HttpOnly` cookie, first-party `/api` proxy, one-time socket tickets | `Plan.md` §0.1, §0.2 R13/R14 |
> | D3 One organization | Schema supports multi-membership; the MVP enforces one active membership in the service; open registration → search → join request → manager approval | `Plan.md` §0.2 R1/R2 |
> | D4 Billing | Last phase; EGP-only internal invoices, no payment gateway | `Plan.md` §0.1 |
> | D5 State & forms | TanStack Query + Zustand + React Hook Form/Zod (no Redux, no TanStack Form) | `Plan.md` §0.1 |


### 🔴 Must be settled before Phases 1–4

#### D1 — API style: tRPC or REST + OpenAPI? (Q61, Q60, Q64)
- **Your answer:** tRPC (Q61), alongside other answers built on REST: types generated from OpenAPI (Q60 C) and `/api/v1` (Q64 A).
- **Floor plan:** REST + OpenAPI + Swagger UI; API documentation is an MVP requirement.
- **Why it matters:** tRPC does not produce OpenAPI or Swagger on its own, and vendors or other external clients may need REST. There are add-ons that generate OpenAPI from tRPC, but they add another layer.
- **Options:**
  - (a) REST + OpenAPI as in the floor plan. This is my recommendation because it matches Q60 and Q64.
  - (b) tRPC, dropping the OpenAPI and Swagger packages and changing the API versioning.
  - (c) tRPC internally with a limited REST surface for external integration.

#### D2 — Authentication, cookies, and hosting (Q80, Q81, Q84, Q97, Q98)
- **Your answers:**
  - Session cookie (Q80 B).
  - Token storage: "other," unspecified (Q81 D).
  - SameSite only for CSRF protection (Q84 B).
  - Frontend on Vercel and API on Render (Q97 C).
  - Custom domain later (Q98 C).
- **Floor plan:** Short-lived JWT + refresh-token rotation + reuse detection.
- **Why it matters:**
  - `vercel.app` and `onrender.com` are different sites (cross-site), so the cookie will not be sent reliably, and many browsers block third-party cookies.
  - SameSite alone is not enough if you have to relax it to make cross-site work.
  - Socket.IO will most likely need a direct connection to the API, so its authentication has to be designed for that.
- **My recommendation:**
  - Start with a custom domain using same-site subdomains (`app.` and `api.`), or use Vercel rewrites for the API.
  - Server-side sessions in Redis are an acceptable and simpler choice than JWT, since Redis is already in the stack (Q87 A).
  - If you choose sessions, remove `jose` and the `refresh_tokens` table from the design and update the security plan.
- **Needed from you:** Decide (a) sessions or JWT + refresh, (b) the CSRF approach, (c) the domain at deploy time.

#### D3 — One organization or several per user, and open registration (Q18, Q17)
- **Your answer:** A user **cannot** belong to more than one organization (Q18 C), and registration is **open** for residents (Q17 C).
- **Floor plan:** A user is a global identity and can belong to several organizations with different roles in each.
- **Why it matters:**
  - Even with a "single organization" decision, the `organization_members` table is still needed; it would just enforce a one-membership constraint and drop the org switcher.
  - Open registration needs a defined path: which organization does a resident join? (invite code / unit code / search by organization name).
- **My recommendation:** Keep the schema supporting multi-membership (the cost is small) and enforce the one-membership rule in the MVP if you want.
- **Needed from you:** (a) whether the single-membership rule lives in the schema or in the application, (b) how a resident is linked to an organization at registration.

#### D4 — Billing, currency, and Stripe (Q14, Q78, Q92)
- **Your answers:** Billing is **core** (Q14 B), currency is "not needed in the MVP" (Q78 A), and Stripe in test mode for the demo (Q92 B).
- **Floor plan:** Billing is a later phase, and it warns that Stripe must not delay the maintenance product.
- **Why it matters:**
  - Invoices without a currency are contradictory; you need `currency` and `numeric(12,2)`.
  - For the Egyptian market you must check Stripe's current availability, and many local businesses use local gateways (Paymob / Fawry).
  - Making billing core enlarges the scope (invoices, payments, webhooks, quotes).
- **My recommendation:** Put billing in the last phase, start with internal invoices without payment, and choose the gateway after verifying availability.
- **Needed from you:** (a) where billing sits in the plan, (b) the currency (EGP only?), (c) the payment gateway.

#### D5 — State management and forms (Q45, Q54)
- **Your answers:** Redux Toolkit (Q45 B) and TanStack Form (Q54 C).
- **Floor plan:** Zustand for client state, TanStack Query for server state, React Hook Form + Zod, and a warning against combining Redux with Zustand.
- **Why it matters:** You need to state that Redux replaces Zustand rather than being added to it, and decide who manages server state (TanStack Query or RTK Query). TanStack Form has fewer resources and examples with shadcn than RHF.
- **My recommendation:** TanStack Query for server state + exactly one client-state library, and RHF + Zod unless you have a technical reason for TanStack Form.
- **Needed from you:** A final decision on (a) client state, (b) server state, (c) the forms library.

### 🟡 To be settled before the relevant module starts

#### D6 — Soft delete on all tables (Q72 B)
- **Floor plan:** Selective soft delete, not the default.
- **Impact:** Every query needs a `deleted_at` filter, unique constraints must become partial (for example `properties(tenant_id, code)` with `WHERE deleted_at IS NULL`), RLS policies are affected, and it makes little sense to soft-delete log and token tables.
- **My recommendation:** Soft delete for business entities only (properties, units, requests, assets...) and not for logs, join tables, or tokens.

#### D7 — Priority and assignment rules (Q25, Q26, Q27)
- **Q27 C:** Priority is set automatically by category, while the workflow in the floor plan says the operations team sets it.
- **Q26 D:** A "full team" on the work order, while the floor plan only has `work_order_assignments` with no Team entity.
- **Q25 C:** Manual and automatic assignment; the automatic part is not in the floor plan.
- **Questions to settle:**
  - Is the automatic priority a "suggestion" that the manager can change, and is the SLA calculated from the final priority?
  - Is a "team" a separate `teams` table, or multiple assignees with roles (Lead / Helper)?
  - What exactly does automatic assignment rely on (category? current workload? location?)

#### D8 — Composite FKs and linking residents to units (Q73, Q77)
- **Q73 D:** Unsure about composite foreign keys. The floor plan recommends them for relationships between tenant-owned tables.
  - **My recommendation:** Apply them to the critical relationships: request → unit, work order → request, assignment → work order, attachment → request.
- **Q77 B:** Linking a resident to a unit through a **simple field**, while the floor plan has a `unit_members` table.
  - **Question:** Can one resident have more than one unit (an owner of several units)? If yes, a simple field is not enough.

#### D9 — Dashboard scope (Q35)
- **Your answer:** Basic counts only.
- **Floor plan:** The dashboard includes open requests, overdue work, critical requests, SLA performance, and workload.
- **Question:** Should you at least add an overdue-SLA counter and the workload distribution across technicians?

#### D10 — Accessibility and testing priority (Q53, Q93)
- **Q53 C:** Accessibility is not a priority, while the floor plan asks not to rely on color alone and to keep adequate contrast in both themes.
  - **My recommendation:** Radix and shadcn cover much of this automatically, so keep a minimum baseline: labels, focus states, contrast, and icon/text alongside status colors.
- **Q93 C:** Testing priority is unit tests, while the floor plan treats tenant-isolation (RLS) tests as part of the Definition of Done. Security tests therefore stay mandatory even if the general priority is unit tests.

#### D11 — Scope size (Q10, Q15, Q36, Q38, Q49, Q56)
- Your answers add to the MVP: vendors (Q15), preventive maintenance (Q38), Kanban (Q49), a landing page (Q56), PDF export (Q36), and billing (Q14).
- Together with "everything" (Q10), this is larger than the recommended MVP.
- **My recommendation:** Keep the floor plan's phases (1 to 8) as the skeleton, and spread these additions across phases 5 and 6 and beyond, after the vertical slice works (per the floor plan's working principle).

#### D12 — Documentation language (Q100, Q4)
- English README + Arabic docs. Since the main audience is HR and recruiters, make sure the README, ADRs, and API docs that they will see are in English.

### 🔧 Technical notes

- **N1 — RLS on Neon (Q68 + Q70):** On managed Postgres services, the default role may be able to bypass RLS. Create a dedicated application role that is neither owner nor `BYPASSRLS`, and verify it with an automated test.
- **N2 — Neon and `set_config`:** The tenant context must be set inside the same transaction (`set_config(..., true)`). This works with pooling, provided you never use session-level settings.
- **N3 — The worker on Render:** BullMQ and Socket.IO need an always-running process, which suits Render but not Vercel serverless. So the API and worker go on Render, and only the frontend goes on Vercel.
- **N4 — Audit log (Q75 C):** Later, but the distinction must stay clear between the activity timeline (user-facing) and the audit log (append-only security record).

---

## 3. Your Full Decisions (All 100 Answers)

### 3.1 Vision and goal

| U # | Question | Your answer | Status |
|---|---|---|---|
| 1 | Primary goal | Portfolio for job applications | ✅ |
| 2 | Target segment | All (property management + compounds + offices) | ✅ |
| 3 | Market | Egypt only | ✅ |
| 4 | Who will see the demo | HR / Recruiters | ✅ |
| 5 | Weekly time | Full-time | ✅ |
| 6 | Working mode | Solo | ✅ |
| 7 | Biggest priority | Technical depth | ✅ |
| 8 | The name FixFlow | Fixed | ✅ |
| 9 | Competitor research | Quick | ✅ |
| 10 | Demo size | Everything | 📈 (D11) |

### 3.2 Users and roles

| U # | Question | Your answer | Status |
|---|---|---|---|
| 11 | User types | Residents + employees/managers/technicians | ✅ |
| 12 | Permission system | Multi-role + custom permissions | ✅ |
| 13 | Asset management | First version in the MVP | ✅ |
| 14 | Billing | Core to the project | ⚠️ (D4) |
| 15 | Vendor/Contractor role | In the MVP | 📈 |
| 16 | Platform Admin | Include it | ✅ |
| 17 | Resident registration | Open registration | ⚠️ (D3) |
| 18 | User in more than one organization | No | ⚠️ (D3) |
| 19 | Custom roles | Full UI for creating roles | ✅ |
| 20 | Resident sees others' requests | No, only their own | ✅ |

### 3.3 Maintenance lifecycle and workflow

| U # | Question | Your answer | Status |
|---|---|---|---|
| 21 | Request vs. work order relationship | A request has multiple work orders | ✅ |
| 22 | Statuses | As in the floor plan | ✅ |
| 23 | Who closes the request | Requester or manager | ✅ |
| 24 | Rejection/cancellation reason | Predefined list of reasons | ✅ |
| 25 | Technician assignment | Manual + automatic | 📈 (D7) |
| 26 | Technicians per work order | A full team | ❓ (D7) |
| 27 | How priority is set | Automatic by category | ❓ (D7) |
| 28 | Maintenance categories | Hierarchical | 📈 |
| 29 | Attachments | Photos only | ✅ |
| 30 | Comments | Public + internal notes | ✅ |

### 3.4 Scope and features

| U # | Question | Your answer | Status |
|---|---|---|---|
| 31 | SLA system | Response + Resolution | ✅ |
| 32 | SLA working hours | 24/7 | ✅ |
| 33 | Escalation | Notification + priority increase | ✅ |
| 34 | Notification channels | Email + in-app | ✅ |
| 35 | Dashboard metrics | Basic counts | ❓ (D9) |
| 36 | Reports and export | CSV + PDF | ✅ |
| 37 | Search | Arabic-aware (trigram / unaccent) | ✅ |
| 38 | Preventive maintenance | In the MVP | 📈 |

### 3.5 Frontend and UX

| U # | Question | Your answer | Status |
|---|---|---|---|
| 39 | Languages | Arabic + English | ✅ |
| 40 | Default language | Arabic | ✅ |
| 41 | Default theme | Light | ✅ |
| 42 | Mobile responsiveness | Responsive web | ✅ |
| 43 | Technician UI | Same standard UI | ❓ (technicians are usually on mobile, so keep the workspace responsive at least) |
| 44 | Component library | shadcn + Radix | ✅ |
| 45 | State management | Redux Toolkit | ⚠️ (D5) |
| 46 | Routing | No preference (default: Vite + React Router) | ❓ |
| 47 | Tables | TanStack Table | ✅ |
| 48 | Charts | Recharts | ✅ |
| 49 | Kanban board | In the MVP | 📈 |
| 50 | Calendar view | Later | ✅ |
| 51 | Fonts | Inter + IBM Plex Sans Arabic | ✅ |
| 52 | Animation | Very light | ✅ |
| 53 | Accessibility | Not a priority | ⚠️ (D10) |
| 54 | Forms library | TanStack Form | ⚠️ (D5) |
| 55 | Frontend structure | Feature-based | ✅ |
| 56 | Landing page | Very simple | 📈 |

### 3.6 Backend and architecture

| U # | Question | Your answer | Status |
|---|---|---|---|
| 57 | Framework | Express 5 | ✅ |
| 58 | Module layers | Controller / Service / Repository | ✅ |
| 59 | ORM | Drizzle | ✅ |
| 60 | Sharing contracts | Shared Zod package + OpenAPI types | ✅ |
| 61 | API style | tRPC | ⚠️ (D1) |
| 62 | Pagination | Cursor for large lists | ✅ |
| 63 | Error format | Custom `{code, message}` | ✅ |
| 64 | Versioning | `/api/v1` | ✅ (but conflicts with tRPC, D1) |
| 65 | Logging | Pino | ✅ |
| 66 | Monorepo | pnpm workspaces | ✅ |
| 67 | Worker | Separate process | ✅ |

### 3.7 Database and multi-tenancy

| U # | Question | Your answer | Status |
|---|---|---|---|
| 68 | Database hosting | Neon | ✅ (N1) |
| 69 | Tenancy model | Shared schema + tenant_id + RLS | ✅ |
| 70 | RLS | In the MVP | ✅ |
| 71 | ID type | UUIDv7 | ✅ |
| 72 | Soft delete | All tables | ⚠️ (D6) |
| 73 | Composite FKs | Not sure | ❓ (D8) |
| 74 | Migrations | drizzle-kit generate | ✅ |
| 75 | Audit log and activity timeline | Audit log later | ✅ (N4) |
| 76 | Property hierarchy | Property > Building > Unit | ✅ |
| 77 | Linking residents to units | Simple field | ❓ (D8) |
| 78 | Currency | Not needed in the MVP | ⚠️ (D4) |
| 79 | Timezone | Per organization | ✅ |

### 3.8 Authentication and security

| U # | Question | Your answer | Status |
|---|---|---|---|
| 80 | Access token | Session cookie | ⚠️ (D2) |
| 81 | Token storage | Other (unspecified) | ❓ (D2) |
| 82 | Login methods | Email + password | ✅ |
| 83 | Password reset and email verification | Both | ✅ |
| 84 | CSRF protection | SameSite only | ⚠️ (D2) |
| 85 | Rate-limit storage | Redis | ✅ |
| 86 | File access | Short-lived presigned URLs | ✅ |

### 3.9 Extra infrastructure and integrations

| U # | Question | Your answer | Status |
|---|---|---|---|
| 87 | Redis | In the MVP | ✅ |
| 88 | Realtime | Socket.IO | ✅ |
| 89 | File storage | Cloudflare R2 | ✅ |
| 90 | Email provider | Resend | ✅ |
| 91 | Sentry | Yes | ✅ |
| 92 | Stripe | Test mode for the demo | 📈 (D4) |

### 3.10 Testing, DevOps, and documentation

| U # | Question | Your answer | Status |
|---|---|---|---|
| 93 | Testing priority | Unit tests | ⚠️ (D10) |
| 94 | Coverage target | 80% | ✅ |
| 95 | Test database | Testcontainers + Docker Compose | ✅ |
| 96 | CI | GitHub Actions | ✅ |
| 97 | Hosting | Vercel + Render | ❓ (D2, N3) |
| 98 | Domain and HTTPS | Later | ❓ (D2) |
| 99 | Demo data | Multi-organization seed + periodic reset | ✅ |
| 100 | Documentation language | English README + Arabic docs | ✅ (D12) |

---

## 4. Resulting Scope from Your Answers

### Inside the MVP
- Authentication (approach per D2) and open registration with a way to link users to an organization (D3).
- Tenant isolation with RLS and composite FKs on the critical relationships.
- RBAC with custom roles and a UI to manage them.
- Properties / Buildings / Units, and assets (first version).
- Hierarchical categories, maintenance requests with attachments (photos only), public and internal comments.
- Multiple work orders per request, manual and automatic assignment, and a team or more than one technician.
- Technician workspace and a Kanban board for requests.
- SLA (response + resolution, 24/7) with escalation by notification and priority increase.
- Email + in-app notifications, and an activity timeline.
- Dashboard, CSV + PDF export, and Arabic-aware search (trigram / unaccent).
- Preventive maintenance (simple version) and the vendor role.
- Arabic/English, RTL/LTR, light/dark, and a simple landing page.
- Redis, BullMQ, Socket.IO, R2, Resend, Sentry.
- Tests targeting 80% coverage, CI on GitHub Actions, Docker, deployment, and demo data.

### Deferred or excluded
- **Later:** calendar view (Q50), audit log (Q75), custom domain (Q98).
- **Will not be built:** PWA, push and WhatsApp/SMS, video attachments, multi-currency, Google OAuth / 2FA / magic link.

### Per decision D4

**Settled:** billing is the **last phase**, EGP-only internal invoices with no gateway
(`Plan.md` §0.1). The paragraph below is the original answer, kept as the record.


- Billing and Stripe: currently "core" per your answer; my recommendation is to move it to the last phase.

---

## 5. Resulting Stack

| Area | Choice | Note |
|---|---|---|
| Frontend | React + TypeScript + Vite | ✅ |
| Routing | React Router | Default (Q46) |
| UI | Tailwind + shadcn/ui + Radix + lucide-react | ✅ |
| Server state | TanStack Query | Needs confirmation (D5) |
| Client state | Redux Toolkit | ⚠️ (D5) |
| Forms | TanStack Form + Zod | ⚠️ (D5) |
| Tables / Charts | TanStack Table / Recharts | ✅ |
| i18n | i18next (Arabic default) | ✅ |
| Backend | Express 5 + TypeScript (ESM) + Zod | ✅ |
| API | tRPC ⚠️ or REST + OpenAPI | Decision D1 |
| DB | PostgreSQL on Neon + Drizzle + `pg` | ✅ |
| Auth | Session cookie ⚠️ or JWT + refresh | Decision D2 |
| Hashing | Argon2 | ✅ |
| Jobs / Realtime | Redis + BullMQ + Socket.IO | ✅ |
| Files / Email | Cloudflare R2 / Resend | ✅ |
| Monitoring / Logs | Sentry / Pino | ✅ |
| Payments | Stripe (test mode) | Decision D4 |
| Testing | Vitest + Testcontainers + Playwright + Testing Library | ✅ |
| Monorepo / CI | pnpm workspaces / GitHub Actions | ✅ |
| Hosting | Vercel (web) + Render (API + worker) | Decision D2 |

---

## 6. Next Steps

1. **Settle D1 to D5** (the API, auth and hosting, single organization, billing, state and forms), because they affect the foundation.
2. **Agree on D6 to D9** before the related modules start.
3. **Start Phase 1** (monorepo and tooling), then the vertical slice: sign in → organization → property → request → assignment → technician update → close.
4. **Update this file** after each decision, and ideally turn the big decisions into ADRs in `docs/decisions/`.
