"""Requirements, quality and design documents (part 2)."""

from __future__ import annotations

from pathlib import Path

from srs_style import Doc

ASSETS = Path(__file__).resolve().parents[2] / "docs" / "deliverables" / "assets"


def nfr(doc: Doc) -> None:
    doc.h1("1. Non-functional requirements")
    doc.p(
        "The functional requirements say what the product does. These say how well it has to do it, "
        "and each one names how it is evidenced — a test, a check or a measurement — because an "
        "unverifiable quality requirement is a wish."
    )
    doc.h2("1.1 Performance and capacity")
    doc.table(
        ["ID", "Requirement", "Target", "Evidence"],
        [
            ["NFR-001", "A read of one request, including its comments and job summary", "p95 ≤ 250 ms at 50 req/s", "Load profile in the testing document; query plans reviewed"],
            ["NFR-002", "The operations dashboard aggregate", "p95 ≤ 700 ms over a 40 000-request tenant", "Indexes on `(tenant_id, status)`, `(tenant_id, created_at)`; plan checked with `EXPLAIN`"],
            ["NFR-003", "Filing a request, end to end", "p95 ≤ 400 ms", "Includes the per-tenant code allocation in the same transaction"],
            ["NFR-004", "A generated PDF report (≈200 rows, Arabic)", "≤ 15 s, streamed not buffered", "Renderer runs in the API container with a bounded Chromium pool"],
            ["NFR-005", "The queue worker", "≥ 5 concurrent jobs per instance, no unbounded fan-out", "`WORKER_CONCURRENCY` capped at 50; each queue has its own consumer"],
            ["NFR-006", "Static assets", "Immutable, hashed, served from the edge", "Vite content hashing plus CDN caching"],
        ],
        widths=[2.0, 6.0, 3.6, 5.0],
    )
    doc.h2("1.2 Security")
    doc.table(
        ["ID", "Requirement", "Implementation"],
        [
            ["NFR-010", "No request may read or write another tenant's row, even with a defect in the service layer", "`tenant_id` on every row; composite foreign keys on `(tenant_id, id)`; row-level security policies per table"],
            ["NFR-011", "Authorisation is deny-wins over the union of a member's roles", "`evaluatePermissions` in `@fixflow/shared`; a disabled role contributes nothing"],
            ["NFR-012", "Passwords are stored only as a memory-hard hash", "argon2id, memory 19 MiB, time cost 2, parallelism 1"],
            ["NFR-013", "The session is not readable by script", "HttpOnly, Secure, SameSite=Lax cookie; server-side record in Redis with a 7-day TTL"],
            ["NFR-014", "Authentication attempts are rate limited per address and per account", "Redis counters; 429 with `Retry-After`"],
            ["NFR-015", "Uploads are validated by content, not by filename", "Magic-byte check; `image/png`, `image/jpeg`, `image/webp` only"],
            ["NFR-016", "Secrets are never committed or logged", "Environment variables; `.env` ignored; log redactor for tokens, cookies and e-mail bodies"],
            ["NFR-017", "Error reports never carry credentials or request bodies", "Sentry `beforeSend` scrubber shared with the log redactor"],
            ["NFR-018", "Browser-side protections are delivered by the edge", "CSP, HSTS, `X-Content-Type-Options`, `Referrer-Policy`, frame-ancestors"],
        ],
        widths=[2.0, 8.4, 6.2],
    )
    doc.h2("1.3 Reliability and recoverability")
    doc.table(
        ["ID", "Requirement", "Implementation"],
        [
            ["NFR-020", "A dependency outage produces a clear 503, never a wrong answer or a hang", "`maxRetriesPerRequest: 1` on ioredis; readiness probe; explicit `SESSION_STORE_UNAVAILABLE` and `RATE_LIMIT_UNAVAILABLE` codes"],
            ["NFR-021", "A retried job does not duplicate its effect", "`processed_jobs` claims plus unique dedupe keys on notifications"],
            ["NFR-022", "A crash during a multi-step write leaves no half state", "Every mutation runs in one transaction; the request code is allocated inside it"],
            ["NFR-023", "The system tolerates a Redis restart without operator action", "Unbounded retry strategy at the connection level; the process does not exit on a blip"],
            ["NFR-024", "Data can be restored to a point in time", "Managed daily backups plus PITR at the provider (confirmed in the console for production)"],
            ["NFR-025", "The product stays usable with email disabled", "Notification rows persist unsent; the UI states the mail state in demo mode"],
        ],
        widths=[2.0, 8.4, 6.2],
    )
    doc.h2("1.4 Usability and accessibility")
    doc.table(
        ["ID", "Requirement", "Implementation"],
        [
            ["NFR-030", "Every screen works in Arabic and English", "i18next catalogues; a test fails when the key sets differ"],
            ["NFR-031", "Layout mirrors correctly in RTL", "Logical CSS properties (`ms-`, `border-e`, `inset-inline-start`); one layout, no mirrored stylesheet"],
            ["NFR-032", "Keyboard operable with a visible focus ring", "Focus-visible styles on every interactive element; skip link on the shell"],
            ["NFR-033", "Contrast at least 4.5:1 for body text in both themes", "Design tokens; audit step in the delivery plan"],
            ["NFR-034", "Empty, loading and error states exist for every data view", "Shared state surfaces, asserted by component tests"],
            ["NFR-035", "Filing a request takes at most three fields and one optional photo", "Form design; the category defaults from the tenant's configuration"],
        ],
        widths=[2.0, 7.4, 7.2],
    )
    doc.h2("1.5 Maintainability and operability")
    doc.table(
        ["ID", "Requirement", "Implementation"],
        [
            ["NFR-040", "One rule, one implementation", "Shared packages for the schema, the contracts and the lifecycle tables"],
            ["NFR-041", "A change cannot merge if it breaks the gates", "Typecheck, lint, format, unused-export check and the full test suite in continuous integration"],
            ["NFR-042", "Behaviour under load is observable", "`/health/ready` and `/health/queues`; structured logs with a request id"],
            ["NFR-043", "A production error is attributable to a release", "Sentry release and environment tags; the image tag is set explicitly"],
            ["NFR-044", "Deployment is reversible", "Tagged images, blueprint in the repository, one-command rollback by tag"],
        ],
        widths=[2.0, 7.4, 7.2],
    )


def quality(doc: Doc) -> None:
    doc.h1("2. Software quality attributes")
    doc.p(
        "ISO/IEC 25010 names the attributes this product is judged on. For each, this section states "
        "the posture — where the design deliberately trades one attribute against another — because "
        "a table of \"high/medium/low\" tells a reader nothing they can check."
    )
    doc.table(
        ["Attribute", "Posture", "The trade made"],
        [
            [
                "Security",
                "Primary. Tenancy is enforced twice (application and database), authorisation is deny-wins, and the session is server-side.",
                "Every query runs in a tenant-scoped transaction with a `set_config` call: a little latency for the guarantee that a forgotten `where` cannot leak.",
            ],
            [
                "Reliability",
                "Primary. The product prefers a visible 503 to a wrong or hanging answer.",
                "One retry on Redis rather than twenty: a fast, explicit failure over a request that never returns.",
            ],
            [
                "Correctness of history",
                "High. A request code, an approval and an invoice number are permanent.",
                "A deleted request leaves a gap in the numbering; edit is append-only where money and promises are concerned.",
            ],
            [
                "Usability",
                "High for the technician path, good elsewhere.",
                "Dense tables for the manager instead of cards: more rows per screen at the cost of a heavier first impression.",
            ],
            [
                "Accessibility",
                "AA as the target, audited per release.",
                "Custom focus styles and larger touch targets cost vertical space on the narrow layout.",
            ],
            [
                "Performance",
                "Adequate and measured, not maximal.",
                "The dashboard aggregates in SQL on demand rather than maintaining a materialised view: simpler and always correct, at the cost of a heavier query.",
            ],
            [
                "Maintainability",
                "High, enforced by the gates.",
                "Seven packages and a shared contract cost setup effort; they are what stops two implementations of one rule.",
            ],
            [
                "Portability",
                "Deliberately limited: PostgreSQL, Redis and S3-compatible storage.",
                "Replacing PostgreSQL would require rewriting the row-level security that makes multi-tenancy safe.",
            ],
            [
                "Localisation",
                "First-class Arabic, first-class English.",
                "No third language is shipped; the catalogue structure is ready for one.",
            ],
            [
                "Observability",
                "Errors and health, not full tracing.",
                "No distributed tracing yet: a request id correlates logs and error events, which is enough to diagnose what the product has today.",
            ],
        ],
        widths=[2.6, 6.6, 7.4],
    )
    doc.h2("2.1 How each attribute is evidenced")
    doc.bullets(
        [
            "**Security** — integration tests that read across tenants through the runtime role and expect zero rows; an audit document with findings closed one by one.",
            "**Reliability** — tests that drop the store mid-request and assert the documented error code; idempotency tests that run a consumer twice.",
            "**Correctness of history** — a test that deletes a request and asserts the next allocated code skips it.",
            "**Usability and accessibility** — component tests for empty, loading and error states, plus a manual keyboard and RTL pass in the delivery plan.",
            "**Performance** — `EXPLAIN` review of the hot queries and the queue-backlog endpoint.",
            "**Maintainability** — the unused-export check (`knip`) and the duplicate-implementation review that removed a second lifecycle table.",
        ]
    )


def business_rules(doc: Doc) -> None:
    doc.h1("3. Business rules")
    doc.p(
        "These are the invariants a tenant would notice if they broke. They are not preferences and "
        "they are enforced somewhere specific — most of them twice, once in the service and once in "
        "a database constraint, because a rule that only lives in code survives exactly until the "
        "next script."
    )
    doc.h2("3.1 Request identity and lifecycle")
    doc.table(
        ["ID", "Rule", "Enforced by"],
        [
            ["BR-001", "A request's human code is unique per tenant and never reused", "`request_counters` only moves forward; the counter is incremented in the same transaction as the insert"],
            ["BR-002", "A request belongs to exactly one tenant and one requester membership", "Composite foreign keys on `(tenant_id, requester_member_id)`"],
            ["BR-003", "A request cannot be closed before it is resolved", "Transition table in `@fixflow/shared`; the service rejects the move"],
            ["BR-004", "Rejecting or cancelling a request requires a reason", "Column constraint plus a service check"],
            ["BR-005", "A request's status is derived from its work orders once any exist", "`aggregateRequestStatus`; the API refuses a hand-set status"],
            ["BR-006", "The building recorded on a request is the building the unit was in when filed", "`building_id_snapshot` is history, not a foreign key"],
            ["BR-007", "A request in a terminal state keeps its SLA record for reporting", "`sla_instances` is never deleted with the request's status"],
        ],
        widths=[2.0, 9.4, 5.2],
    )
    doc.h2("3.2 Assignment and execution")
    doc.table(
        ["ID", "Rule", "Enforced by"],
        [
            ["BR-010", "A work order has exactly one lead at a time", "Partial unique index on live assignments with `role = 'lead'`"],
            ["BR-011", "A member can hold at most one live assignment on the same order", "Partial unique index; unassigning sets `unassigned_at`"],
            ["BR-012", "A completed job records when it completed", "Check constraint: `status <> 'completed' or completed_at is not null`"],
            ["BR-013", "Two managers editing the same job cannot silently overwrite each other", "Optimistic `version`; the loser receives 409 with the current version"],
            ["BR-014", "Checklist order is stable and unique inside a job", "`(work_order_id, position)` uniqueness"],
            ["BR-015", "Logged minutes are between 1 and 1440", "Check constraint"],
        ],
        widths=[2.0, 9.4, 5.2],
    )
    doc.h2("3.3 Service levels")
    doc.table(
        ["ID", "Rule", "Enforced by"],
        [
            ["BR-020", "A request's clock uses the policy version active when it was filed", "`sla_instances.policy_version`; the policy row is immutable once used"],
            ["BR-021", "Only one policy is active per tenant at a time", "Partial unique index on `is_active`"],
            ["BR-022", "Priority multipliers may shrink a target but never grow it", "Check constraint `> 0 and <= 1`"],
            ["BR-023", "The clock pauses only in `waiting_parts`, and the paused time is recorded", "`paused_at` / `paused_total_seconds`; the policy lists its pause states"],
            ["BR-024", "A breach is recorded once per level, and escalation never repeats a level", "Unique key on `(tenant_id, request_id, level)` in `sla_escalations`"],
            ["BR-025", "A resolved request is auto-closed after seven unconfirmed days", "Worker sweep; the notification carries the reason"],
        ],
        widths=[2.0, 9.4, 5.2],
    )
    doc.h2("3.4 Money and identity")
    doc.table(
        ["ID", "Rule", "Enforced by"],
        [
            ["BR-030", "An invoice number is unique per tenant and never reused", "`invoice_counters`, same pattern as the request code"],
            ["BR-031", "Only an approved quote can become an invoice line", "Service guard on the quote's state"],
            ["BR-032", "A member's permissions are the union of their roles, minus explicit denies", "`evaluatePermissions`; deny wins"],
            ["BR-033", "A disabled role grants nothing, including its denies", "The evaluator skips disabled roles entirely"],
            ["BR-034", "The last administrator of a tenant cannot be demoted", "Service guard on membership changes"],
            ["BR-035", "A user's notification preferences are global to the person, not per tenant", "`notification_preferences` has no `tenant_id`, and no route accepts a user id"],
            ["BR-036", "An internal note reaches staff only", "Visibility column plus the attachment and notification producers refusing internal content"],
        ],
        widths=[2.0, 9.4, 5.2],
    )
    doc.note(
        "Every rule above has a matching case in the integration suite, and the ones that could fail "
        "silently under concurrency (BR-010, BR-013, BR-021, BR-024) have a test that runs the race "
        "rather than the happy path."
    )


def interfaces(doc: Doc) -> None:
    doc.h1("4. Hardware, software and communication interfaces")
    doc.p(
        "The product has no device drivers and no hardware of its own; it has boundaries. This "
        "section states each one, what crosses it, and how a failure is presented."
    )
    doc.h2("4.1 Hardware interfaces")
    doc.table(
        ["Interface", "Present?", "Detail"],
        [
            ["Barcode or QR scanner", "Indirect", "Assets carry a code printed and scanned into any browser text field; no driver integration"],
            ["Camera", "Yes, via the browser", "File input with `capture` on mobile; the image is uploaded through the same validated endpoint"],
            ["Printer", "Via the browser", "Reports and invoices print from the PDF viewer; no direct driver"],
            ["Sensors, meters, building systems", "No", "Out of scope (see Purpose §1.1); the data model accommodates an asset per device"],
            ["Biometric or card readers", "No", "Not part of this product"],
            ["POS or payment terminals", "No", "Payments are not processed"],
        ],
        widths=[4.6, 2.6, 9.4],
    )
    doc.h2("4.2 Software interfaces")
    doc.table(
        ["System", "Protocol and contract", "Direction", "Failure behaviour"],
        [
            ["PostgreSQL 18", "SQL over TLS; Drizzle ORM; `set_config('app.current_tenant', …)` per transaction", "API and worker → database", "Readiness fails; authenticated routes answer 503"],
            ["Redis", "RESP over TCP; sessions, rate limits, BullMQ queues", "API and worker → Redis", "Explicit 503 codes; worker retries with backoff"],
            ["S3-compatible storage", "HTTPS, SigV4 presigned URLs", "API and worker → storage", "Upload rejected at the point of failure; export job marked failed"],
            ["Email provider", "HTTPS JSON API", "Worker → provider", "Rows remain unstamped and are retried; nothing is marked sent"],
            ["Error tracking", "HTTPS envelope", "API and worker → Sentry", "Swallowed after a bounded retry; the request continues"],
            ["Chromium (PDF)", "Child process via the DevTools protocol", "API → local browser", "Export fails with a typed error; a stale path falls back to the platform search"],
        ],
        widths=[3.4, 6.6, 3.2, 5.4],
    )
    doc.h2("4.3 Communication interfaces")
    doc.table(
        ["Channel", "Detail"],
        [
            ["HTTPS, browser ↔ API", "JSON over TLS; cookie session; `Idempotency-Key` honoured on mutating endpoints where a retry is plausible"],
            ["HTTPS, API ↔ client apps", "Versioned under `/api/v1`; errors are `{ code, message, requestId }`, never a raw stack"],
            ["Server-sent / long-poll", "Realtime invalidation hints only; the browser refetches through the normal cache. Vercel rewrites do not carry WebSocket upgrades, so Socket.IO falls back to long-polling"],
            ["Signed URLs", "Short-lived (minutes) for attachments and exports; the key namespace decides the route, so an export link cannot be served as an attachment"],
            ["Outbound email", "Multipart HTML and plain text; one message per recipient per batch window"],
            ["Webhooks (inbound)", "None today. A billing provider would arrive here; the request-id and signature conventions are in the architecture notes"],
        ],
        widths=[4.6, 12.0],
    )
    doc.h2("4.4 API surface at a glance")
    doc.code(
        """
POST   /api/v1/auth/register | login | logout | password-reset
GET    /api/v1/auth/me
GET    /api/v1/demo/status                    # drives the demo banner
POST   /api/v1/demo/sandbox                   # demo mode only

GET    /api/v1/organizations/:id/dashboard
GET    /api/v1/organizations/:id/maintenance-requests
POST   /api/v1/organizations/:id/maintenance-requests
GET    /api/v1/organizations/:id/maintenance-requests/:requestId
POST   /api/v1/organizations/:id/maintenance-requests/:requestId/comments
GET    /api/v1/organizations/:id/work-orders
PATCH  /api/v1/organizations/:id/work-orders/:workOrderId
GET    /api/v1/organizations/:id/me/notifications
GET    /api/v1/organizations/:id/me/notifications/unread-count
GET    /api/v1/organizations/:id/exports/requests.pdf?lang=ar
GET    /api/v1/organizations/:id/uploads/:uploadId/content

GET    /health/ready        # database and redis
GET    /health/queues       # eight queues, backlog per queue
"""
    )


def erd(doc: Doc) -> None:
    doc.h1("1. Entity relationship model")
    doc.p(
        "Forty-one tables, grouped into nine domains. The figure is a domain map — what belongs with "
        "what — and the table beneath it is the authoritative inventory, because a diagram that "
        "tries to show every column of forty-one tables is a diagram nobody reads."
    )
    doc.h2("1.1 Domain map")
    doc.figure(ASSETS / "erd.png", "Figure 1.1 — FixFlow data model, by domain. Arrows are the "
               "principal references; every tenant-scoped table also carries `tenant_id`.", 16.5)
    doc.h2("1.2 Table inventory")
    doc.table(
        ["Domain", "Tables", "Note"],
        [
            ["Tenancy and identity", "organizations, organization_directory, slug_history, users, "
             "organization_members, invitations, auth_tokens", "`users` is global; membership is what a tenant owns"],
            ["Access control", "roles, role_permissions, member_roles, permissions",
             "`permissions` is the one deliberately global table; roles are per tenant"],
            ["Sites and assets", "properties, buildings, units, unit_members, assets, maintenance_categories",
             "A unit can move between buildings without breaking its history"],
            ["Requests", "maintenance_requests, request_counters, request_comments, request_attachments, "
             "activity_events, related_requests", "The lifecycle spine; counted per tenant"],
            ["Execution", "work_orders, work_order_assignments, work_order_tasks, work_logs",
             "A job has one lead, optional helpers, an ordered checklist and time entries"],
            ["Service levels", "sla_policies, sla_instances, sla_escalations",
             "Policies are versioned; an instance pins the version it started under"],
            ["Vendors and billing", "vendors, vendor_quotes, work_order_vendor_assignments, invoices, "
             "invoice_lines, invoice_counters, payments", "Money is decimal, never floating point"],
            ["Planned maintenance", "preventive_schedules, preventive_runs",
             "A schedule materialises requests; the run record prevents doubles"],
            ["Notifications and jobs", "notifications, notification_preferences, processed_jobs",
             "`dedupe_key` is unique per recipient; `processed_jobs` claims a job id"],
        ],
        widths=[3.6, 8.0, 5.0],
    )
    doc.h2("1.3 The rules the schema enforces rather than promises")
    doc.bullets(
        [
            "**Composite foreign keys.** A child row references `(tenant_id, id)`, not just `id`. A tenant A row therefore cannot point at a tenant B parent — the database refuses it, so a service bug becomes an error instead of a leak.",
            "**Unique targets for those keys.** Each parent carries a redundant `unique (tenant_id, id)`; without it the composite key above could not be declared at all.",
            "**Partial unique indexes for live state.** \"One lead per job\" and \"one active SLA policy\" are enforced with `where` clauses, so history can keep the rows that were superseded.",
            "**Row-level security.** Every tenant table has a policy keyed on `current_setting('app.current_tenant')`; the runtime role can read only what the transaction declared. A query with no context returns nothing.",
            "**Check constraints as documentation.** Status values, multiplier ranges, non-blank titles and the completed-means-timestamp rule live in the schema, so the allowed values are readable from the database rather than from a service switch.",
            "**History is not a foreign key.** `building_id_snapshot` on a request records where the unit was when the report was filed; it is deliberately not a reference, because the unit may move.",
        ]
    )
    doc.note(
        "The full DDL, the policy definitions and the index rationale are in `docs/database/`. This "
        "document states the shape and the invariants; that one states the choices."
    )


def use_case(doc: Doc) -> None:
    doc.h1("1. Use case model")
    doc.p(
        "Seven actors and sixteen use cases. The boundary matters more than the count: nothing an "
        "actor can do reaches the database except through a use case, and every use case names the "
        "permission or membership it depends on."
    )
    doc.landscape()
    doc.figure(ASSETS / "use-case.png", "Figure 1.1 — Use case diagram. Solid arrows are actor "
               "initiation; dashed arrows are «include» and «extend» relationships.", 25.0)
    doc.portrait()
    doc.h1("2. Use case detail")
    doc.table(
        ["ID", "Use case", "Primary actor", "Precondition", "Outcome"],
        [
            ["UC-01", "Sign up / sign in", "Visitor", "None", "A session, or an account awaiting verification (immediate in demo mode)"],
            ["UC-02", "Raise a request", "Requester", "Active membership", "A request with a unique code and a running SLA clock"],
            ["UC-03", "Track own requests", "Requester", "`request.view_own`", "Only their own requests, with public comments"],
            ["UC-04", "Attach photo evidence", "Requester, technician", "Membership in the request's tenant", "A validated image, bound to the request, served over a signed link"],
            ["UC-05", "Work the queue", "Technician", "A live assignment", "Their assigned jobs, filterable by status"],
            ["UC-06", "Update work order and checklist", "Technician", "A live assignment; `workorder.update_status`", "A new status, a ticked task, a work log; the parent request re-derived"],
            ["UC-07", "Log time and notes", "Technician", "Assignment on that job", "Minutes between 1 and 1440 and a note, in history"],
            ["UC-08", "Triage, assign, close", "Manager", "`request.assign` / `request.close`", "Dispatched work, or a closed request with an actor recorded"],
            ["UC-09", "Watch SLA and overdue", "Manager", "`request.view_all`", "The overdue queue and per-request breach state"],
            ["UC-10", "Manage members, roles, permissions", "Org admin", "`member.manage`, `role.manage`", "Membership changes; the last admin protected"],
            ["UC-11", "Manage sites, assets, vendors", "Org admin", "`property.manage`, `asset.manage`, `vendor.manage`", "Registry changes scoped to the tenant"],
            ["UC-12", "Approve quotes", "Manager", "`quote.approve`", "An approved amount that can become an invoice line"],
            ["UC-13", "Export reports and invoices", "Manager, admin", "`report.view`, `invoice.manage`", "A CSV or a locale-correct PDF behind a signed link"],
            ["UC-14", "Submit a quote", "Vendor", "An engagement on that job", "A quote awaiting approval; no access to anything else"],
            ["UC-15", "Sweep reminders and auto-close", "Scheduler", "A due target", "A reminder notification, or an automatic closure recorded with its reason"],
            ["UC-16", "Batch notifications", "Scheduler", "Unsent notification rows", "One message per recipient, the included rows stamped"],
        ],
        widths=[1.6, 4.6, 2.6, 4.2, 6.0],
    )
    doc.h2("2.1 What the diagram deliberately leaves out")
    doc.bullets(
        [
            "**Tenant creation and deletion.** A tenant is provisioned by an operator or a seed, not by a use case a stranger can reach.",
            "**Sign-in failure handling.** It is behaviour inside UC-01, not a use case of its own.",
            "**Every report variant.** One use case covers exports; the formats are data.",
            "**The demo sandbox.** It is an administrative endpoint, deliberately not part of the tenant's model.",
        ]
    )


def timeline(doc: Doc) -> None:
    doc.h1("1. Front-end delivery timeline")
    doc.p(
        "Twenty-eight weeks of front-end work in six blocks. The plan is expressed in relative weeks "
        "rather than calendar dates because the sequence is what carries the design decisions: "
        "tokens before screens, the shell before the features inside it, and the RTL and "
        "accessibility audit before launch rather than after it."
    )
    doc.h2("1.1 The schedule")
    doc.figure(ASSETS / "timeline.png", "Figure 1.1 — Front-end delivery plan, relative weeks.", 16.5)
    doc.h2("1.2 Work breakdown")
    doc.table(
        ["Weeks", "Block", "Deliverable", "Gate"],
        [
            ["1-3", "Foundations", "Design tokens, layout kit, logical-property strategy", "A page renders correctly in both directions"],
            ["3-4", "Localisation", "Arabic and English catalogues, formatters, plural rules", "Catalogue parity test passes"],
            ["5-6", "Sign-in", "Register, login, verification, password reset, route guards", "A stranger can reach a workspace"],
            ["7-8", "Shell", "Navigation, header, notification slot, theme and language switchers", "Every route renders inside one shell"],
            ["9-12", "Requests", "List with URL-persisted filters, detail, comments, attachments", "A request can be followed end to end"],
            ["13-14", "Execution", "Technician workspace, work orders, checklist, time log", "A technician can finish a job on a phone"],
            ["15-16", "Registry", "Properties, buildings, units, assets", "The hierarchy is navigable without dead ends"],
            ["17-18", "Service levels", "SLA badges, overdue queue, policy editor", "Breach state agrees with the API"],
            ["19-20", "Dashboard", "Aggregates, workload, resolution trend", "Every number traces to a query"],
            ["21-22", "Access control", "Members, roles, permission matrix", "Deny-wins is visible in the UI"],
            ["23-24", "Money", "Vendors, quotes, invoices", "A quote becomes an invoice line"],
            ["25", "Accessibility", "Keyboard paths, focus order, contrast, RTL audit", "Audit findings closed"],
            ["26", "Resilience", "Realtime invalidation, offline and slow-network states", "A dropped socket is invisible to the user"],
            ["27-28", "Launch", "Demo tenants, published tour, demo banner", "A stranger can sign up and be told why no mail arrives"],
        ],
        widths=[1.8, 2.6, 7.0, 5.8],
    )
    doc.h2("1.3 Why the order is this one")
    doc.bullets(
        [
            "**Tokens before screens.** Colours, spacing and radii are learned from the token set; a screen built before them invents a fourth grey.",
            "**The shell before its contents.** Navigation and the notification slot are layout, and retrofitting them into finished screens is where an RTL layout breaks.",
            "**Execution before breadth.** The technician path is the hardest case for touch and for state; getting it right early constrains the rest.",
            "**Access control before money.** A permission bug in the quote screen is a financial bug.",
            "**Audit before launch, not as a backlog item.** An accessibility pass at the end is a rework project; four weeks before launch it is a checklist.",
        ]
    )
    doc.note(
        "Weeks are effort-relative and assume one front-end developer. The plan records sequence and "
        "gates, not a promise about a calendar; the actual delivery log, with the defect that forced "
        "each change, is in `docs/planning/project.md`."
    )


def architecture(doc: Doc) -> None:
    doc.h1("1. Architecture")
    doc.p(
        "Two processes, one database, one queue and one object store. The shape is deliberately "
        "unexciting: everything that serves a request is stateless, everything slow is a job, and "
        "the database is the only place a business rule can be trusted to hold."
    )
    doc.figure(ASSETS / "architecture.png", "Figure 1.1 — Runtime architecture. The browser holds no "
               "authority; both server processes reach the same tenant-scoped data.", 16.5)
    doc.h2("1.1 The packages")
    doc.table(
        ["Package", "Responsibility", "Depends on"],
        [
            ["`packages/shared`", "Lifecycle tables, permission evaluator, SLA arithmetic, reminders, contracts of behaviour", "Nothing (pure TypeScript)"],
            ["`packages/contracts`", "Zod schemas for every request and response body", "shared"],
            ["`packages/db`", "Drizzle schema, migrations, RLS policies, repositories, seeds, demo dataset", "shared"],
            ["`packages/config`", "ESLint, TypeScript and Tailwind presets", "—"],
            ["`apps/api`", "HTTP surface, authentication, authorisation, orchestration", "db, contracts, shared"],
            ["`apps/worker`", "Eight queue consumers: notifications, reminders, SLA scan, exports, cleanup", "db, shared"],
            ["`apps/web`", "React single-page application", "contracts (types only)"],
        ],
        widths=[3.6, 9.4, 3.6],
    )
    doc.h2("1.2 Decisions worth defending")
    doc.bullets(
        [
            "**Row-level security in addition to service checks.** It is not defence in depth for its own sake: it is what makes \"forgot the tenant filter\" a visible error rather than a silent leak, and the tests prove it by querying through the runtime role.",
            "**A separate discovery role for the sweeps.** The SLA scan and the reminder sweep must find due work across all tenants without reading tenant rows; they run as a role that owns the tables, and only ids travel back to the per-tenant processor.",
            "**Derived request status.** Status is computed from the work orders rather than stored and hand-maintained, so the two cannot disagree after a partial update.",
            "**Idempotency as a first-class concern.** `processed_jobs` claims a job id, notification dedupe keys make a retried mutation a no-op, and every consumer is safe to run twice.",
            "**Exports in the worker.** A PDF render takes seconds; doing it inside a request would hold a connection and time out at the edge. The request returns a job, and the download uses a signed link.",
        ]
    )
    doc.h2("1.3 Failure behaviour")
    doc.table(
        ["Failure", "What the user sees", "What the operator sees"],
        [
            ["Database unreachable", "`503` with a request id; the page shows a retry surface", "Readiness fails; the platform holds the deploy"],
            ["Redis unreachable", "`503 SESSION_STORE_UNAVAILABLE` on authenticated routes", "Logged with the connection error; queues back off"],
            ["Storage rejects a write", "The upload fails with the reason; no record is created", "The error carries the key and the tenant"],
            ["PDF browser missing", "Export fails with a typed error", "The health endpoint reports the renderer"],
            ["Email provider down", "Nothing; in-app notifications still arrive", "Rows remain unstamped; the digest retries"],
            ["Worker stopped", "The product keeps working; reminders and exports pause", "`/health/queues` shows a growing backlog"],
        ],
        widths=[3.6, 6.4, 6.6],
    )


def backend(doc: Doc) -> None:
    doc.h1("1. Backend")
    doc.p(
        "The API is an Express 5 application in TypeScript. It owns authentication, authorisation, "
        "the request lifecycle and the orchestration of everything slow. This document describes the "
        "server half of FixFlow: the layers, the middleware order, and the parts that exist because "
        "of a specific production failure."
    )
    doc.h2("1.1 Composition")
    doc.table(
        ["Layer", "What it does", "What it must never do"],
        [
            ["Route", "Declares the path, the schema and the permission", "Contain a rule"],
            ["Middleware", "Session resolution, tenant resolution, rate limit, request id, error mapping", "Reach into a repository"],
            ["Service", "The use case: validate, authorise, orchestrate, emit a notification", "Talk to `pg` directly"],
            ["Repository", "Tenant-scoped queries through Drizzle", "Decide who may call it"],
            ["Shared package", "The rules both processes need: lifecycle, permissions, SLA arithmetic", "Touch the network"],
        ],
        widths=[3.0, 8.6, 5.0],
    )
    doc.h2("1.2 Middleware order, and why")
    doc.code(
        """
1. requestId          attach a UUID, echo it, put it on every log line and error body
2. securityHeaders    CSP, HSTS, nosniff, referrer policy
3. bodyLimit          reject oversized bodies before parsing
4. cookieSession      parse the HttpOnly cookie
5. sessionStore       load the session from Redis (503 if the store is down)
6. rateLimit          per-address and per-account counters
7. tenantResolver     membership + tenant id for this request
8. authorise          permission check per route, deny-wins
9. handler            the use case
10. errorMapper       typed error -> status + code + requestId, never a stack
"""
    )
    doc.h2("1.3 Tenancy")
    doc.p(
        "Every authenticated route resolves a membership, and every database call runs inside "
        "`withTenant(db, tenantId, …)`, which opens a transaction, sets `app.current_tenant` for that "
        "transaction, and only then runs the query. The runtime database role is not superuser and "
        "cannot bypass the policy. Two consequences follow: a route that forgets the wrapper returns "
        "nothing rather than everything, and a background job that needs cross-tenant discovery uses "
        "the separate discovery role rather than a hole in the policy."
    )
    doc.h2("1.4 Error contract")
    doc.table(
        ["Status", "Code", "When"],
        [
            ["400", "`VALIDATION_FAILED`", "A body or query failed the Zod schema; the field errors are listed"],
            ["401", "`UNAUTHENTICATED`", "No session, or an expired one"],
            ["403", "`FORBIDDEN`", "A live membership without the required permission"],
            ["404", "`NOT_FOUND`", "Also returned for another tenant's id, deliberately: existence is not disclosed"],
            ["409", "`STALE_VERSION` / `CONFLICT`", "Optimistic locking or a state transition refused"],
            ["413", "`PAYLOAD_TOO_LARGE`", "An upload over the limit"],
            ["429", "`RATE_LIMITED`", "With `Retry-After`"],
            ["503", "`SESSION_STORE_UNAVAILABLE`, `RATE_LIMIT_UNAVAILABLE`", "A dependency is down; the client may retry"],
        ],
        widths=[1.8, 6.4, 8.4],
    )
    doc.h2("1.5 What the worker owns")
    doc.bullets(
        [
            "**Notification digest.** Collects unsent rows per recipient, sends one message, stamps exactly the rows it included.",
            "**Reminder sweep.** Discovers targets (an unacknowledged assignment past its priority window, a job that stopped moving, a resolved request awaiting confirmation), then re-reads each inside its tenant before acting.",
            "**SLA scan.** Recomputes due state, records a breach once per level, escalates without repeating a level.",
            "**Exports.** Renders CSV or a locale-correct PDF with a bounded browser pool, uploads to the object store, and returns a signed link.",
            "**Cleanup.** Expires stale uploads, sandbox tenants and processed job claims.",
            "**Idempotency everywhere.** Each consumer claims its job id first; a second delivery is a no-op rather than a second notification or a second email.",
        ]
    )
    doc.note(
        "The API and the worker share the database package deliberately: the lifecycle table, the "
        "permission evaluator and the SLA arithmetic have exactly one implementation, so the two "
        "processes cannot disagree about what a status means."
    )
