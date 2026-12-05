# FixFlow — Project Floor Plan & Engineering Blueprint

> **Project type:** Senior-level portfolio project / production-style demo  
> **Product:** Maintenance & Service Management SaaS  
> **Positioning:** “Maintenance Operations, Under Control.”  
> **Primary goal:** Build a credible, well-engineered, multi-tenant SaaS application that demonstrates product thinking, backend architecture, frontend engineering, database design, security, testing, DevOps, and deployment.

---

## 1. Project Vision

**FixFlow** is a maintenance and service-management platform for property-management companies, residential compounds, office buildings, and facilities teams.

It centralizes the maintenance lifecycle: a resident or employee reports an issue, the operations team reviews and prioritizes it, a technician or vendor is assigned, work is tracked against an SLA, and the requester can follow progress until resolution.

This is a **production-style portfolio demo**, not a commitment to build every feature of a commercial enterprise platform. The implementation should prioritize coherent workflows, sound architecture, security, testability, documentation, and a deployed demo over an unnecessarily large feature count.

### Product value

- Replace scattered calls, chats, spreadsheets, and paper-based maintenance requests.
- Give operations teams visibility into workload, priorities, technician assignments, and overdue work.
- Give requesters a clear status and activity history.
- Give managers measurable service performance through SLA and analytics.
- Support multiple organizations with strict tenant isolation.

### Reference products for product and UX research

Use these as inspiration and competitive references; do not copy their branding or interfaces:

- Property Meld
- FMX
- UpKeep
- MaintainX

Research their public product pages, workflows, terminology, and dashboard patterns when refining the product.

---

## 2. Users, Roles, and Core Workflows

The following product choices were presented for confirmation and had not yet been submitted in the previous conversation. Until confirmed, treat the recommended defaults as assumptions:

- **User types:** Residents/requesters plus employees and managers/technicians.
- **External contractors:** Consider allowing contractors/vendors as a later extension.
- **Authorization:** Multi-role membership with custom permissions.
- **Asset management:** Include a useful first version.
- **Billing:** Keep billing as a later phase rather than making it a core MVP dependency.

### Proposed user types

| User | Main responsibilities |
|---|---|
| Resident / Requester | Create requests, attach photos, track status, add comments, confirm resolution |
| Employee | Report issues and follow requests relevant to their location |
| Property / Operations Manager | Review requests, set priority, assign technicians, monitor SLA and workload |
| Technician | View assigned work, update status, add work logs, upload evidence, complete tasks |
| Vendor / Contractor | Optional external role for assigned work and quotes |
| Organization Admin | Manage organization settings, members, roles, properties, and policies |
| Platform Admin | Optional internal administration across the demo platform |

A user may belong to more than one organization. Their roles and permissions can differ by organization.

### Core maintenance lifecycle

```text
Submitted
   |
   v
Pending / Under Review
   |
   v
Assigned
   |
   v
In Progress
   |
   +------> Waiting for Parts / On Hold
   |                  |
   |                  v
   +<-----------------+
   |
   v
Resolved
   |
   v
Closed
```

A request may also be rejected or cancelled with a recorded reason. Keep the request lifecycle and work-order lifecycle conceptually distinct if the domain requires it.

### Core workflows

1. A requester creates a maintenance request and selects a property/unit/category.
2. The requester describes the issue and optionally uploads photos.
3. The operations team reviews the request and sets its priority.
4. A work order is created or linked and assigned to a technician.
5. The technician accepts or starts the work.
6. The technician records progress, tasks, notes, and evidence.
7. The system evaluates SLA deadlines and escalates overdue work.
8. The work is marked resolved; the requester or manager can close it.
9. The activity timeline records important events throughout the process.
10. Managers use dashboards and reports to monitor operations.

---

## 3. Scope and Feature Plan

### MVP / portfolio-critical features

- Authentication and session management.
- Organization membership and tenant-aware authorization.
- Properties, buildings, and units.
- Maintenance request creation and listing.
- Request details, comments/activity, and file attachments.
- Priority and status management.
- Work-order creation and technician assignment.
- Technician workspace/dashboard.
- SLA policy and deadline tracking.
- Email notifications for important events.
- Activity timeline.
- Manager dashboard with useful operational metrics.
- Arabic and English localization.
- RTL and LTR layouts.
- Dark and light themes.
- API documentation.
- Automated tests.
- Docker-based local development and deployed demo.

### Advanced features

- Redis caching where it measurably helps.
- Background jobs and scheduled SLA checks.
- Realtime updates through Socket.IO.
- Asset management.
- Vendor management and quotes.
- Advanced analytics and exports.
- Audit logs and administrative history.
- Object storage for attachments.
- Sentry monitoring.
- Payment/billing integration using Stripe, after the core workflows are stable.

### Explicitly avoid early overengineering

- Do not begin with microservices. Use a modular monolith.
- Do not introduce Redux alongside Zustand without a real need.
- Do not use Prisma alongside Drizzle.
- Do not add every package at project initialization.
- Do not build a full billing subsystem before the maintenance workflows are complete.
- Do not create abstractions that have no current use case.

---

## 4. Recommended Technology Stack

### Frontend

| Area | Technology | Purpose |
|---|---|---|
| Framework | React | UI |
| Language | TypeScript | Type safety |
| Build tool | Vite | Development and production build |
| Routing | React Router | Client-side navigation |
| Styling | Tailwind CSS | Utility-first styling |
| Components | shadcn/ui + Radix UI | Accessible component foundation |
| Icons | lucide-react | Consistent icons |
| Server state | TanStack Query | API cache, fetching, mutations |
| Client state | Zustand | Small shared client state |
| HTTP | Axios | API client |
| Forms | React Hook Form | Form handling |
| Validation | Zod + @hookform/resolvers | Shared/runtime validation |
| Tables | TanStack Table | Data-heavy tables |
| Virtualization | TanStack Virtual | Large lists where needed |
| Charts | Recharts | Dashboard charts |
| Dates | date-fns | Date formatting and calculations |
| Calendar | react-day-picker | Date selection |
| Uploads | react-dropzone | File upload UX |
| Drag and drop | dnd-kit | Reordering/assignment interactions when needed |
| Notifications | Sonner | Toast notifications |
| Motion | Motion | Restrained interface animation |
| i18n | i18next + react-i18next | Arabic/English |
| Language detection | i18next-browser-languagedetector | Initial language selection |
| Translation loading | i18next-http-backend | Translation resources |
| Theme | CSS variables / theme provider | Light and dark mode |

`next-themes` can be used in a Vite React app despite its name, but verify compatibility with the selected Tailwind/shadcn setup. A small custom theme provider is also reasonable.

### Backend

| Area | Technology | Purpose |
|---|---|---|
| Runtime | Node.js | Server runtime |
| Framework | Express 5 | HTTP API |
| Language | TypeScript | Type safety |
| Validation | Zod | Request/environment validation |
| Configuration | dotenv | Environment variables |
| Security headers | Helmet | HTTP security headers |
| CORS | cors | Cross-origin policy |
| Compression | compression | Response compression |
| Cookies | cookie-parser | Cookie parsing |
| Rate limiting | express-rate-limit | Request throttling |
| Logging | Pino + pino-http | Structured logs |
| Status codes | http-status-codes | Consistent HTTP codes |
| Database | PostgreSQL | Relational data |
| ORM | Drizzle ORM | Typed SQL access and migrations |
| PostgreSQL driver | pg | Node PostgreSQL driver |
| Authentication | jose | JWT signing and verification |
| Password hashing | argon2 | Password hashing |
| Cache / queue | Redis | Cache, queue infrastructure |
| Jobs | BullMQ | Background processing |
| Realtime | Socket.IO | Live updates |
| Realtime scaling | @socket.io/redis-adapter | Multi-instance Socket.IO adapter |
| Object storage | Cloudflare R2 via AWS S3 SDK | Attachments and images |
| Email | Resend | Transactional email |
| Payments | Stripe | Optional later billing |
| Monitoring | Sentry | Error monitoring |
| API schema | @asteasolutions/zod-to-openapi | OpenAPI generation |
| API UI | swagger-ui-express | Swagger UI |
| Typed client generation | openapi-typescript | API types |

Use `pg` as the PostgreSQL driver; do not install a second PostgreSQL driver such as `postgres` without a specific reason.

### Runtime module system

Use **ESM**, not CommonJS.

Backend TypeScript configuration:

- `module: "NodeNext"`
- `moduleResolution: "NodeNext"`
- Set `"type": "module"` in the backend package's `package.json`.
- Use `.js` extensions in relative imports that will resolve to emitted JavaScript.
- Keep frontend TypeScript resolution appropriate for Vite/bundler workflows.

### Development, quality, and testing tools

- `tsx` for TypeScript development execution.
- `eslint`, `typescript-eslint`, `eslint-config-prettier`, `prettier`.
- `eslint-plugin-import-x`, `eslint-plugin-unused-imports`.
- `knip` to find unused dependencies/exports.
- `husky`, `lint-staged`.
- `@commitlint/cli`, `@commitlint/config-conventional`.
- `vitest` for unit/integration test runner.
- `@testing-library/react`, `@testing-library/user-event`, `@testing-library/jest-dom`, `@testing-library/dom`.
- `supertest` and `@types/supertest` for HTTP integration tests.
- `testcontainers` for realistic database integration tests.
- `@faker-js/faker` for test data.
- `playwright` / `@playwright/test` for end-to-end browser tests.
- `msw` for frontend API mocking.
- `jsdom` for frontend test environment.
- `@vitejs/plugin-react`.
- Relevant TypeScript type packages such as `@types/node`, `@types/express`, `@types/cors`, `@types/compression`, `@types/cookie-parser`, `@types/pg`, `@types/react`, and `@types/react-dom`.

**Dependency strategy:** Install packages when the feature that needs them is being implemented. Keep the dependency graph understandable.

---

## 5. Monorepo and Repository Structure

Use **pnpm Workspaces** in a monorepo.

```text
fixflow/
├── apps/
│   ├── web/                 # React + Vite frontend
│   ├── api/                 # Express HTTP API
│   └── worker/              # BullMQ background worker process
│
├── packages/
│   ├── contracts/           # Shared API contracts and schemas
│   ├── shared/              # Small cross-app shared utilities/types
│   ├── eslint-config/       # Shared lint configuration
│   └── typescript-config/   # Shared TS configurations
│
├── infrastructure/
│   ├── docker/
│   ├── compose/
│   └── scripts/
│
├── docs/
│   ├── architecture/
│   ├── api/
│   ├── database/
│   ├── deployment/
│   └── decisions/
│
├── .github/
│   └── workflows/
│
├── docker-compose.yml
├── pnpm-workspace.yaml
├── package.json
└── README.md
```

### Architectural style

Use a **Modular Monolith**:

- One cohesive backend codebase.
- Clear business modules and module boundaries.
- API and worker can run as separate processes.
- Shared database and domain logic.
- No internal network calls between microservices.
- Modules can be extracted later if scale or team boundaries justify it.

The worker is a separate process for operational reasons, not a separate microservice architecture.

### Suggested backend modules

```text
apps/api/src/
├── app/
├── config/
├── db/
├── middleware/
├── modules/
│   ├── auth/
│   ├── organizations/
│   ├── users/
│   ├── properties/
│   ├── maintenance/
│   ├── work-orders/
│   ├── sla/
│   ├── notifications/
│   ├── assets/
│   ├── vendors/
│   ├── billing/
│   ├── reports/
│   └── audit/
├── shared/
└── server.ts
```

Within a module, use Controller / Service / Repository / Schema layers where they provide value. Avoid mechanically creating empty layers for trivial features.

---

## 6. Design System and UX Direction

### Brand and visual direction

- Product name: **FixFlow**
- Product line: **Maintenance Operations, Under Control.**
- Visual style: clean, minimal, enterprise SaaS, information-dense but readable.
- Avoid decorative UI that competes with operational data.
- Use consistent spacing, typography, status semantics, and interaction patterns.

### Color tokens

| Token | Suggested value | Use |
|---|---|---|
| Primary | `#2563EB` | Main actions and brand |
| Indigo | `#4F46E5` | Secondary emphasis |
| Teal | `#0D9488` | Positive operational states |
| Slate | `#64748B` | Neutral elements |
| Success | `#16A34A` | Success |
| Warning | `#D97706` | Warning |
| Danger | `#DC2626` | Errors/critical |
| Info | `#0284C7` | Informational state |

Use CSS variables/design tokens. Dark mode should change the token values rather than requiring separate component implementations.

### Typography

Suggested typefaces:

- Arabic: IBM Plex Sans Arabic.
- Latin: Inter.

Suggested hierarchy:

| Element | Size |
|---|---:|
| Page title | 24–30 px |
| Section heading | 18–20 px |
| Card heading | 14–16 px |
| Body | 14–16 px |
| Table text | 13–14 px |
| Helper text | 12 px |

### Layout

- Collapsible sidebar.
- Top bar with search, notifications, and user profile.
- Fluid main content.
- 12-column responsive grid where useful.
- Data tables should prioritize scanability and useful density.
- Use skeletons, empty states, loading states, and error states intentionally.

### RTL and LTR requirements

Arabic and English must both be first-class experiences.

- Support RTL and LTR at the document/layout level.
- In RTL, sidebar/navigation should be on the right; in LTR, on the left.
- Prefer CSS logical properties (`margin-inline-start`, `padding-inline-end`, `inset-inline-start`, etc.) over hard-coded `left` and `right`.
- Check icons, chevrons, breadcrumbs, table alignment, charts, forms, and modal positioning in both directions.
- Test language switching without corrupting the current route or form state.

### Theme requirements

- Light mode.
- Dark mode.
- Persist user preference.
- Respect system preference on first visit if appropriate.
- Ensure contrast and semantic status colors remain accessible in both themes.

### Key screens

1. **Organization Dashboard**
   - Open requests, overdue work, critical requests, SLA performance, workload.
2. **Maintenance Requests**
   - Search, filters, status/priority, property/unit, created date, requester.
3. **Work Order Details**
   - Request context, assigned technician, tasks, logs, attachments, timeline, SLA.
4. **Technician Workspace**
   - My assignments, due/overdue work, status updates, task checklist, work logs.
5. **Properties & Assets**
   - Properties, buildings, units, assets, maintenance history.
6. **Organization Settings**
   - Members, roles, permissions, SLA policies, preferences.
7. **Authentication**
   - Login, registration/invitation, password reset, session handling.

### Status and priority semantics

Suggested request/work status colors:

| Status | Color intent |
|---|---|
| Pending | Gray |
| Assigned | Blue |
| In Progress | Indigo |
| Waiting for Parts | Orange |
| Resolved | Teal |
| Closed | Green |
| Rejected | Red |

Suggested priority colors:

| Priority | Color intent |
|---|---|
| Low | Gray |
| Medium | Blue |
| High | Orange |
| Critical | Red |

Do not rely on color alone; always show readable labels/icons where appropriate.

---

## 7. High-Level System Design

### Request path

```text
Browser / React App
       |
       v
Cloudflare DNS / CDN / WAF
       |
       v
Express API
   |       \
   |        \----> Redis (cache, rate limits, queues)
   |
   v
PostgreSQL (tenant isolation with RLS)
   |
   +----> BullMQ / Redis ----> Worker process
   |                              |
   |                              +--> Resend (email)
   |                              +--> Cloudflare R2 (file operations)
   |                              +--> SLA scheduled jobs
   |
   +----> Socket.IO (realtime events)
   |
   +----> Stripe (later billing integration)
```

This is a logical view; actual deployment topology can be simpler for the first demo.

### Main backend domains

- Auth & Identity
- Organizations and Memberships
- Properties, Buildings, Units
- Maintenance Requests
- Work Orders and Assignments
- SLA Engine
- Assets
- Vendors
- Billing (later)
- Notifications
- Reports
- Audit Logs

### Why a modular monolith?

- Easier transactions across related business data.
- No network calls between internal services.
- Simpler local development and deployment.
- Easier debugging and testing for a solo portfolio project.
- Clear boundaries preserve the option to extract a module later.

---

## 8. Database Design

### Database choices

- PostgreSQL.
- Drizzle ORM.
- Shared database and shared schema for multiple tenants.
- Tenant-owned records carry a `tenant_id`.
- UUID identifiers; UUIDv7 is a good candidate when generated consistently by the application/database tooling.
- Use `timestamptz` for timestamps.
- Use `numeric(12,2)` for monetary amounts where appropriate.
- Use transactions for multi-step business operations.
- Use soft delete selectively, not as a default for every table.
- Keep audit history append-only.
- Use cursor pagination for large or frequently changing lists; offset pagination can remain for smaller admin tables.

### Proposed table groups

#### Identity and access

- `users`
- `organizations`
- `organization_members`
- `roles`
- `permissions`
- `role_permissions`
- `member_roles`
- `refresh_tokens`

#### Property domain

- `properties`
- `buildings`
- `units`
- `unit_members`
- `assets`

#### Maintenance domain

- `maintenance_categories`
- `maintenance_requests`
- `work_orders`
- `work_order_assignments`
- `work_order_tasks`
- `work_logs`
- `request_attachments`

#### SLA and history

- `sla_policies`
- `sla_instances`
- `audit_logs`
- `activity_events`

#### Vendors and billing (later/optional)

- `vendors`
- `vendor_quotes`
- `invoices`
- `payments`

### Identity and tenant membership

A user is a global identity and can belong to multiple organizations. Membership-specific roles and permissions belong to the organization membership, not globally to the user.

For example, the same person may be a technician in Organization A and a manager in Organization B.

### Tenant ownership

Every tenant-owned table should have a `tenant_id`, including related child tables. Truly global reference data (for example, a global permissions catalog) may not need one.

Do not trust `tenant_id` supplied in a request body or query string. Resolve the active tenant from authenticated, verified membership context.

---

## 9. PostgreSQL Row-Level Security (RLS)

RLS is an additional database-level tenant-isolation boundary, not a replacement for application authorization.

### Enable and force RLS

Example:

```sql
ALTER TABLE maintenance_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE maintenance_requests FORCE ROW LEVEL SECURITY;
```

Apply the corresponding policy strategy to every tenant-owned table.

### Database roles

Suggested roles:

- `fixflow_owner`: schema ownership and migrations.
- `fixflow_app`: runtime application role.
- `fixflow_readonly`: optional read-only/reporting role.

The runtime role must not be a superuser, table owner, or have `BYPASSRLS`.

`FORCE ROW LEVEL SECURITY` does not protect against a superuser or a role with `BYPASSRLS`.

### Set tenant context transaction-locally

```sql
SELECT set_config('app.current_tenant', 'TENANT_UUID', true);
```

The third argument `true` makes the setting transaction-local.

### Example tenant policy

```sql
CREATE POLICY tenant_isolation
ON maintenance_requests
FOR ALL
TO fixflow_app
USING (
  tenant_id =
  NULLIF(current_setting('app.current_tenant', true), '')::uuid
)
WITH CHECK (
  tenant_id =
  NULLIF(current_setting('app.current_tenant', true), '')::uuid
);
```

- `USING` filters which existing rows can be selected, updated, or deleted.
- `WITH CHECK` constrains inserted rows and the resulting values of updated rows.
- Missing tenant context should result in no tenant rows being visible and should reject writes.

### Critical connection-pool rule

Set the tenant context and perform all relevant queries inside the **same database transaction**.

Do not set tenant context at session scope with `false`; pooled connections may be reused by another request and leak tenant context.

A typical operation should conceptually:

1. Begin transaction.
2. Set transaction-local tenant context.
3. Execute all tenant-scoped queries.
4. Commit or roll back.

The worker must also establish trusted tenant context for every tenant-scoped job.

### Composite foreign keys

Use composite keys/constraints to prevent accidental cross-tenant relationships even if application code has a bug.

For example, create `UNIQUE (tenant_id, id)` on a parent table, then reference both values:

```sql
FOREIGN KEY (tenant_id, unit_id)
REFERENCES units (tenant_id, id)
```

Apply this pattern to relevant tenant-owned relationships.

### RLS test plan

Test at least:

- Tenant A can read its own rows.
- Tenant A cannot read Tenant B rows.
- Tenant A cannot update Tenant B rows.
- Tenant A cannot delete Tenant B rows.
- Tenant A cannot insert a row with Tenant B's tenant ID.
- Missing tenant context returns no tenant rows.
- Invalid tenant context fails safely.
- Reused pooled connections do not retain the previous tenant's context.
- Worker jobs establish the correct tenant context.

---

## 10. Indexing and Query Performance

Create indexes based on real access patterns. Initial candidates:

```sql
CREATE INDEX maintenance_requests_tenant_status_created_idx
ON maintenance_requests (tenant_id, status, created_at DESC);

CREATE INDEX maintenance_requests_tenant_priority_created_idx
ON maintenance_requests (tenant_id, priority, created_at DESC);

CREATE INDEX maintenance_requests_tenant_unit_created_idx
ON maintenance_requests (tenant_id, unit_id, created_at DESC);

CREATE INDEX work_orders_tenant_status_scheduled_idx
ON work_orders (tenant_id, status, scheduled_at);

CREATE INDEX work_order_assignments_tenant_assignee_order_idx
ON work_order_assignments (tenant_id, assignee_id, work_order_id);

CREATE INDEX sla_instances_open_due_idx
ON sla_instances (tenant_id, resolution_due_at)
WHERE completed_at IS NULL;

CREATE INDEX activity_events_tenant_request_created_idx
ON activity_events (tenant_id, request_id, created_at DESC);

CREATE INDEX audit_logs_tenant_entity_created_idx
ON audit_logs (tenant_id, entity_type, entity_id, created_at DESC);
```

Useful unique constraints:

- `properties (tenant_id, code)`
- `invoices (tenant_id, invoice_number)`
- `organizations (slug)`

Other guidance:

- Add GIN indexes for JSONB only when query patterns justify them.
- Evaluate full-text search against the actual language requirements. A `simple` text-search configuration is not a sophisticated Arabic stemming/tokenization solution.
- Example starting point for basic text search:

```sql
to_tsvector(
  'simple',
  coalesce(title, '') || ' ' || coalesce(description, '')
)
```

- Use `EXPLAIN (ANALYZE, BUFFERS)` to validate expensive queries.
- Avoid speculative indexes; each index adds write and storage overhead.

---

## 11. Authentication and Authorization

### Authentication

- Password hashing with Argon2.
- Short-lived access JWTs.
- Refresh tokens with rotation.
- Store refresh-token records securely and support revocation.
- Use secure, HTTP-only cookies where appropriate for browser sessions.
- Validate token issuer, audience, expiry, and signature.
- Add rate limiting to authentication-sensitive endpoints.
- Implement logout and refresh-token reuse detection/revocation strategy.

### Authorization

- Organization membership is the tenant access boundary.
- Roles and permissions are scoped to organization membership.
- Use server-side permission checks for every protected operation.
- Do not treat frontend route guards as security.
- Avoid trusting organization/tenant identifiers supplied by the client.
- Consider resource-level checks (for example, whether a technician can access a particular assigned work order).

---

## 12. API Design and Documentation

- Use versioned routes, e.g. `/api/v1/...`.
- Validate request params, query, and body with Zod.
- Keep response/error shapes consistent.
- Use appropriate HTTP status codes.
- Add pagination, filtering, sorting, and search deliberately.
- Generate OpenAPI documentation from schemas where practical.
- Serve Swagger UI for interactive API exploration.
- Generate frontend-facing types from OpenAPI if it reduces duplication.

Suggested API domains:

```text
/api/v1/auth
/api/v1/organizations
/api/v1/members
/api/v1/properties
/api/v1/units
/api/v1/maintenance-requests
/api/v1/work-orders
/api/v1/sla
/api/v1/assets
/api/v1/vendors
/api/v1/notifications
/api/v1/reports
```

Keep contracts shared where useful through `packages/contracts`, but avoid forcing frontend and backend to share implementation details.

---

## 13. Caching, Background Jobs, and Realtime

### Redis

Use Redis selectively for:

- BullMQ queues.
- Socket.IO adapter.
- Cache for expensive, frequently read data where invalidation is understood.
- Rate-limit storage if a distributed deployment requires it.

Do not cache every endpoint by default. Establish cache keys, TTLs, tenant scoping, and invalidation rules.

### BullMQ worker

Run a separate worker process for:

- Transactional email delivery.
- Attachment processing if needed.
- SLA deadline checks and escalations.
- Scheduled reminders.
- Retryable integrations.
- Other work that should not block an HTTP response.

Jobs should be idempotent where possible. Include tenant context and sufficient identifiers in job payloads; validate them before processing.

### Socket.IO

Use realtime events for meaningful user-facing updates:

- New request assigned.
- Work-order status changed.
- New comment/activity.
- SLA escalation or alert.

Use rooms scoped to the organization and/or authorized user. Do not broadcast tenant data globally. When running multiple API instances, use the Redis adapter.

---

## 14. File Storage, Email, Payments, and Monitoring

### File storage

- Cloudflare R2.
- AWS S3 SDK-compatible client.
- Use presigned upload/download URLs where appropriate.
- Validate file size, type, and ownership.
- Store metadata in PostgreSQL, not binary files.
- Ensure an attachment belongs to the same tenant and authorized resource.
- Do not expose private object URLs without authorization.

### Email

- Resend for transactional messages.
- Send through BullMQ rather than blocking request handling.
- Use templates for assignment, status updates, invitations, and SLA alerts.
- Record delivery attempts/status where useful.
- Make retries safe and avoid duplicate sends where possible.

### Payments

- Stripe is a later-stage integration, not an MVP dependency.
- If billing is implemented, model invoices/payment states carefully and verify webhook signatures.
- Treat payment provider events as asynchronous and potentially repeated.

### Billing integrity principles (P11 and later)

- **Money is integer minor units.** `numeric(12,2)` is the storage type and decimal strings cross the wire; balances, tax, and totals are calculated in integer piasters, never floating point.
- **Issued invoices are immutable.** After issue, the number, work-order reference, lines, prices, tax, totals, currency, and issue document cannot be edited in place. A draft is editable; a correction is a void with a reason plus a replacement or a credit note.
- **Payments are auditable.** Every receipt records its amount, currency, method, provider reference, related invoice, recording actor from the session, and server creation time. Receipts are append-only; failed attempts and refunds never rewrite or delete a captured payment.
- **Overpayment and concurrency protection are mandatory.** The outstanding balance is derived from committed payments inside a transaction; the invoice row is locked, and a database trigger repeats the rule. Frontend validation is never the safeguard.
- **Issued PDFs are immutable snapshots.** The issue render is stored privately with its object key, SHA-256 hash, size, and creation time. Downloads verify and serve those bytes; an issued invoice is never silently re-rendered because a template or its data changed.
- **Issuance is recoverable, not falsely atomic.** An invoice is marked issued only after rendering and storage succeed. Object-storage writes are outside the database transaction, so retries use a deterministic key and orphaned objects are reconciled.
- **Provider events are idempotent.** A future payment integration verifies webhook signatures, stores each provider event once, resolves the tenant and invoice from trusted server-side data, and applies duplicate or out-of-order events safely.
- **Billing stays a later stage.** Manual payment recording may arrive first; Stripe or another gateway is optional and must not delay core maintenance workflows. No provider dependency is added until a phase explicitly scopes it.

### Monitoring and logging

- Sentry for error monitoring.
- Pino structured logs.
- Include request IDs/correlation IDs.
- Do not log passwords, access tokens, refresh tokens, private attachment URLs, or sensitive personal data.
- Add health/readiness endpoints for deployment.
- Monitor worker failures and queue backlog, not only API errors.

---

## 15. Testing Strategy

### Unit tests

Test business rules and pure functions:

- Permission evaluation.
- SLA deadline calculations.
- Status transitions.
- Priority rules.
- Validation and mapping logic.

### Integration tests

Use a real PostgreSQL instance where practical through Testcontainers:

- Repository queries.
- Transactions.
- RLS policies.
- Composite foreign keys.
- Authentication/authorization boundaries.
- API request/response behavior using Supertest.

### Frontend tests

- Components and forms.
- Validation and error states.
- RTL/LTR rendering.
- Theme behavior.
- Loading/empty/error states.
- User interactions.

### End-to-end tests

Use Playwright for critical journeys:

1. Login.
2. Create a maintenance request.
3. Manager reviews and assigns it.
4. Technician starts work and records progress.
5. Technician resolves the work.
6. Requester/manager sees the updated timeline.
7. A user from another tenant cannot access the first tenant's data.

### Quality gates

CI should run:

- Formatting check.
- Lint.
- Type checking.
- Unit tests.
- Integration tests where configured.
- Production build.
- E2E smoke tests in a suitable environment.

---

## 16. DevOps, Containerization, and Deployment

### Local development

Use Docker Compose for infrastructure such as:

- PostgreSQL.
- Redis.
- Mailpit for local email testing.
- Optional local supporting services.

Run app processes either inside containers or locally according to the development workflow, but document one reliable default path.

### Containers

- Dockerfiles for web/API/worker as appropriate.
- Multi-stage builds.
- Small production runtime images.
- Non-root runtime user.
- Health checks.
- Environment variables/secrets supplied at runtime.
- Do not bake secrets into images.
- Keep development and production configurations distinct.

### CI/CD

GitHub Actions workflow can:

1. Install pnpm dependencies with lockfile enforcement.
2. Run lint and type checks.
3. Run tests.
4. Build applications.
5. Build Docker images.
6. Push images to GitHub Container Registry (GHCR).
7. Deploy to the selected hosting environment.

### Production demo checklist

- HTTPS.
- Environment-specific configuration.
- Database migrations run safely.
- Secure authentication cookies/configuration.
- CORS restricted to known frontend origins.
- Rate limiting.
- Backups or documented database recovery approach.
- Health checks.
- Error monitoring.
- Demo seed data that does not contain real personal information.
- Clear README with live demo URL and test credentials if provided.
- Document limitations and any mocked integrations honestly.

Possible hosting providers should be selected based on the final architecture and budget. Keep the deployment design portable with Docker rather than tightly coupling the project to one provider.

---

## 17. Documentation Deliverables

The repository should explain not only how to run the app, but why important decisions were made.

Suggested documentation:

```text
docs/
├── architecture/
│   ├── system-overview.md
│   ├── modular-monolith.md
│   └── request-lifecycle.md
├── api/
│   └── api-conventions.md
├── database/
│   ├── data-model.md
│   ├── tenant-isolation.md
│   └── indexing-strategy.md
├── deployment/
│   ├── local-development.md
│   ├── docker.md
│   └── production-demo.md
└── decisions/
    ├── 0001-modular-monolith.md
    ├── 0002-postgresql-and-drizzle.md
    ├── 0003-multi-tenant-model.md
    └── 0004-rls-and-tenant-context.md
```

Also include:

- Main `README.md`.
- Environment variable reference (`.env.example` without secrets).
- ERD diagram.
- OpenAPI/Swagger docs.
- Local setup instructions.
- Seed/demo account instructions.
- Test instructions.
- Deployment instructions.
- Known limitations and roadmap.

Architecture Decision Records (ADRs) should capture important choices and trade-offs, not just the final technology list.

---

## 18. Implementation Roadmap

Build incrementally in phases. Each phase should leave the repository in a runnable state.

### Phase 1 — Monorepo and tooling

- Initialize pnpm workspace.
- Create apps and shared packages.
- Configure TypeScript, ESLint, Prettier, and scripts.
- Add Docker Compose for PostgreSQL, Redis, and Mailpit.
- Add `.env.example`.
- Establish CI baseline.

**Exit condition:** workspace installs, apps start, lint/typecheck/build work.

### Phase 2 — Backend foundation

- Express app and server lifecycle.
- Configuration validation.
- Structured logging.
- Error handling.
- Security middleware.
- Database connection and Drizzle setup.
- Migration workflow.
- Health endpoints.
- OpenAPI baseline.

**Exit condition:** API runs, connects to PostgreSQL, and exposes documented health/API endpoints.

### Phase 3 — Frontend foundation

- Vite React app.
- Routing and layout.
- Component foundation.
- Design tokens and theme.
- Arabic/English i18n.
- RTL/LTR behavior.
- API client and TanStack Query.
- Shared form/validation patterns.

**Exit condition:** responsive app shell works in both languages, directions, and themes.

### Phase 4 — Authentication and authorization

- Users and organizations.
- Memberships.
- Login/logout/refresh.
- Refresh-token rotation.
- Roles and permissions.
- Tenant resolution.
- RLS foundation and tests.

**Exit condition:** authenticated users can access only authorized organization data.

### Phase 5 — Core business modules

Suggested order:

1. Properties/buildings/units.
2. Maintenance categories and requests.
3. Attachments.
4. Work orders and assignments.
5. Technician workspace.
6. Activity timeline.
7. SLA policies and instances.
8. Notifications.
9. Manager dashboard and reports.

**Exit condition:** complete end-to-end maintenance workflow works.

### Phase 6 — Advanced infrastructure

- Redis caching where justified.
- BullMQ worker.
- Email delivery.
- SLA scheduled jobs/escalations.
- Socket.IO realtime updates.
- R2 file storage.
- Sentry monitoring.
- Optional asset/vendor workflows.

**Exit condition:** asynchronous and realtime behavior is reliable, observable, and tenant-safe.

### Phase 7 — Testing and quality

- Unit tests for domain logic.
- Integration tests with PostgreSQL.
- RLS and cross-tenant security tests.
- Frontend component tests.
- Playwright end-to-end workflows.
- CI quality gates.

**Exit condition:** critical workflows and security boundaries have automated coverage.

### Phase 8 — DevOps and production demo

- Production Dockerfiles.
- CI image build and publish.
- Deployment configuration.
- Production migrations.
- HTTPS and environment setup.
- Monitoring and health checks.
- Seeded demo organization/data.
- Complete documentation.

**Exit condition:** public production demo is usable and reproducible from documented steps.

---

## 19. Portfolio and CV Quality Bar

The project should demonstrate engineering judgment, not merely a long list of technologies.

A strong portfolio presentation should show:

- A live deployed demo.
- Screenshots or a short walkthrough of the core workflow.
- Clear system architecture diagram.
- ERD and tenant-isolation explanation.
- OpenAPI/Swagger documentation.
- Meaningful automated test coverage.
- CI pipeline.
- Dockerized local setup.
- A concise README.
- ADRs explaining major trade-offs.
- Security considerations, especially multi-tenancy and RLS.
- Honest notes about what is production-like versus simplified for a demo.

Avoid claiming the system is enterprise-production-ready unless operational security, resilience, compliance, backups, and load behavior have actually been validated.

### Example CV description (revise after implementation)

**FixFlow — Multi-Tenant Maintenance & Service Management SaaS**

Designed and built a production-style, multi-tenant maintenance management platform using React, TypeScript, Express, PostgreSQL, and Drizzle ORM. Implemented organization-scoped RBAC, PostgreSQL Row-Level Security, maintenance request and work-order workflows, SLA tracking, background jobs, realtime updates, file storage, automated testing, and Docker-based CI/CD deployment.

Only list features that have actually been implemented and tested.

---

## 20. Key Engineering Decisions and Warnings

1. **Modular monolith first:** separate modules and processes without premature microservices.
2. **ESM:** use NodeNext and `"type": "module"` in the backend.
3. **One PostgreSQL driver:** use `pg` with Drizzle for this plan.
4. **One ORM:** Drizzle; do not add Prisma in parallel.
5. **One client-state library:** Zustand for client state; TanStack Query for server state.
6. **Tenant identity is trusted server context:** never accept tenant identity as authorization from the client.
7. **RLS context is transaction-local:** all tenant-scoped queries must run inside the same transaction after setting context.
8. **Runtime DB role must not bypass RLS.**
9. **Composite tenant foreign keys:** use them to block cross-tenant references at the database level.
10. **Workers need tenant context too:** background jobs are not exempt from tenant isolation.
11. **Activity timeline and audit log are different:**
    - Activity events are user-facing history of operational events.
    - Audit logs are security/business records for review and should be append-only.
12. **Do not cache without an invalidation plan.**
13. **Realtime events must be tenant- and authorization-scoped.**
14. **File access must be authorized:** an unguessable object key is not a complete authorization system.
15. **Arabic search needs evaluation:** basic PostgreSQL `simple` text search may not meet Arabic language expectations.
16. **Add packages as needed:** avoid a bloated initial install.
17. **Test tenant isolation explicitly:** do not assume RLS works merely because a policy exists.
18. **Billing is optional/later:** do not let Stripe delay the maintenance product.
19. **Do not overstate production readiness:** document demo simplifications and operational limitations.

---

## 21. Open Decisions to Confirm

These were the four product-scope questions awaiting the user's choices:

| Decision | Recommended default | Alternatives |
|---|---|---|
| User types | Residents + employees/managers/technicians | Employees only; or include external contractors |
| Authorization | Multi-role + custom permissions | Single role per member |
| Asset management | Include a focused first version | Defer |
| Billing | Later phase | Core feature |

Until these are confirmed, the architecture above is a recommended blueprint rather than a finalized product specification.

---

## 22. Definition of Done

A credible first release is done when:

- A user can sign in and work within an authorized organization.
- Tenant A cannot access Tenant B's data through API, database queries, or background jobs.
- A requester can create a maintenance request with optional attachments.
- A manager can prioritize and assign work.
- A technician can update work, record logs, and resolve it.
- SLA deadlines are calculated and overdue work is surfaced.
- Users can see an activity timeline.
- Important notifications are delivered asynchronously.
- Dashboard metrics reflect real stored data.
- Arabic/English, RTL/LTR, and light/dark modes work.
- Critical flows have automated tests.
- The app can be started locally through documented steps.
- CI validates code quality and builds.
- A deployed demo is available with safe demo data.
- Architecture, database, API, and deployment documentation are present.

---

**Working principle:** Build the smallest complete vertical slice first—authentication, one organization, one property, one request, one assignment, one technician update, and one resolution—then expand the platform without weakening the architecture.
