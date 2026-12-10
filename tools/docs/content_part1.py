"""Project and product sections of the FixFlow SRS (part 1).

Each builder receives a ``Doc`` and adds blocks. Keeping them as plain functions
rather than a data blob lets a section use a table where a table is clearer and
prose where prose is, without inventing a mini-language for it.
"""

from __future__ import annotations

from srs_style import Doc


def purpose(doc: Doc) -> None:
    doc.h1("1. Purpose")
    doc.p(
        "This document states what FixFlow is for, who it serves, and what it must do. It is the "
        "reference the rest of the project set is measured against: every other document — the "
        "requirements, the diagrams, the test report, the deployment plan — either derives from "
        "this one or explains how it is met."
    )
    doc.h2("1.1 Scope of the product")
    doc.p(
        "FixFlow is a multi-tenant web application for organisations that maintain buildings, "
        "sites and equipment. A tenant registers its properties, buildings and units, takes "
        "maintenance reports from the people who occupy them, turns those reports into scheduled "
        "work, and measures the whole operation against a service-level agreement it defines "
        "itself. The product is complete in that sense: a tenant can run its maintenance operation "
        "in it without a second system, and can export what auditors ask for."
    )
    doc.table(
        ["In scope", "Out of scope"],
        [
            [
                "Tenant onboarding, membership and role-based access",
                "Payments, payroll and procurement accounting",
            ],
            [
                "Properties, buildings, units and assets",
                "IoT telemetry ingestion and device control",
            ],
            [
                "Request intake, triage, assignment and closure",
                "Native mobile applications (the web app is responsive)",
            ],
            [
                "Work orders, checklists, time logs and photo evidence",
                "Machine learning for predictive failure detection",
            ],
            [
                "SLA policies, clocks, breach detection and escalation",
                "Third-party marketplace for contractors",
            ],
            [
                "Vendors, quotes, invoices and preventive schedules",
                "Real-time chat (notifications and comments cover the need)",
            ],
            [
                "Reports: Arabic and English CSV and PDF exports",
                "Self-service billing of the tenant to FixFlow itself",
            ],
        ],
        widths=[7.2, 7.2],
    )
    doc.h2("1.2 How this set is organised")
    doc.p(
        "The specification follows ISO/IEC/IEEE 29148 §9 for the requirements sections and keeps a "
        "few project records beside them because a reader evaluating the product needs both the "
        "promise and the evidence. Documents are grouped as product definition (Purpose, Product "
        "Perspective, Product Functions, User Classes), requirements (Non-Functional, Quality "
        "Attributes, Business Rules, Constraints), design (ERD, Use Case, Architecture, Front-end "
        "Timeline), delivery (Implementation Plan, Deployment Plan, Testing), and use (User "
        "Documentation, User Manual, Project Documentation). The Proposal and the Reference list "
        "bookend the set."
    )
    doc.h2("1.3 Terminology and conventions")
    doc.p(
        "**Tenant** means one organisation and its data; **membership** links a person to a tenant "
        "and is the subject of every permission. **Request** is the maintenance report a person "
        "files; **work order** is one job on that request; **task** is a checklist line inside a "
        "work order. Headings that say *shall* are mandatory requirements; *should* marks a "
        "judgement call that may be traded against cost. Document conventions, including the "
        "identifier scheme and the terminology table, are in DocumentConventions.docx."
    )


def audience(doc: Doc) -> None:
    doc.h1("2. Intended audience and reading suggestions")
    doc.p(
        "Five groups read this set, and they do not need the same chapters. The table says what "
        "each one should read first and what they can safely skip; the recommendation exists "
        "because a specification nobody finishes has failed at its only job."
    )
    doc.table(
        ["Audience", "Read first", "Why", "Can skip"],
        [
            [
                "Evaluator, customer or investor",
                "Purpose, Product Perspective, Product Functions, User Documentation",
                "Decides whether the product does the job, not how it is built",
                "Architecture, ERD field detail, Testing",
            ],
            [
                "Technical reviewer",
                "Architecture, ERD, Non-Functional Requirements, Testing",
                "Looks for the tenancy model, the failure modes and the evidence",
                "Proposal, User Manual",
            ],
            [
                "Developer joining the project",
                "Architecture, ERD, Business Rules, Design Constraints, Implementation Plan",
                "Needs the invariants before the code",
                "Proposal, Project Documentation",
            ],
            [
                "Operations engineer",
                "Operating Environment, Deployment Plan, Testing, User Manual",
                "Runs it, backs it up and diagnoses it",
                "Proposal, Quality Attributes",
            ],
            [
                "Tenant administrator or end user",
                "User Documentation, User Manual",
                "Uses the product",
                "Everything else",
            ],
        ],
        widths=[3.6, 4.6, 4.2, 3.2],
    )
    doc.h2("2.1 A ten-minute path through the set")
    doc.numbered(
        [
            "Purpose (this document) — the problem and the boundary.",
            "Product Perspective and Product Functions — where it sits and what it does.",
            "User Classes and Characteristics — who is affected and how their rights differ.",
            "Use Case Diagram — the same scope, drawn.",
            "Architecture and ERD — how it is put together, and why that shape.",
            "Non-Functional Requirements and Software Quality Attributes — the promises about behaviour under load, attack and failure.",
            "Testing Document — how each promise above is evidenced.",
            "Deployment Plan and User Manual — how it is run and how it is used.",
        ]
    )
    doc.note(
        "Every claim in this set points at an artefact that exists: a migration, a route, a test "
        "file, or a running deployment. Where something is designed but not built, the text says "
        "so in the same sentence. A specification that overstates is worse than one that is short."
    )


def perspective(doc: Doc) -> None:
    doc.h1("3. Product perspective")
    doc.p(
        "FixFlow is a new, self-contained product rather than the next release of an existing "
        "system, but it does not start from an empty world: it replaces the spreadsheet, the "
        "WhatsApp group and the shared inbox that a facilities team uses today, and it has to live "
        "beside the accounting system that issues the invoices. This section places it."
    )
    doc.h2("3.1 System context")
    doc.p(
        "A browser talks to a React single-page application, which talks to an HTTP API. The API "
        "owns the database and the object store; a separate worker process consumes the queue and "
        "does everything that must not block a request: notification batching, SLA scans, reminder "
        "sweeps, exports and cleanup. Nothing in the browser holds authority — every permission "
        "decision and every tenant boundary is enforced on the server, and the database enforces "
        "the tenant boundary again underneath it."
    )
    doc.figure(
        __import__("pathlib").Path(__file__).resolve().parents[2]
        / "docs/deliverables/assets/architecture.png",
        "Figure 3.1 — System context. The browser holds no authority; the API and the worker both go "
        "through the same tenant-scoped database access.",
        16.5,
    )
    doc.h2("3.2 Relationship to other systems")
    doc.table(
        ["External system", "Direction", "What crosses the boundary", "If it is unavailable"],
        [
            [
                "PostgreSQL 18",
                "Outbound, required",
                "All business state; row-level security is applied per tenant",
                "Readiness fails, API answers 503; nothing is cached in the browser",
            ],
            [
                "Redis",
                "Outbound, required",
                "Session records, rate-limit counters, job queues",
                "Sessions cannot be read: 503 SESSION_STORE_UNAVAILABLE rather than a silent logout",
            ],
            [
                "S3-compatible object store (R2)",
                "Outbound, required for files",
                "Photos, generated PDF and CSV exports",
                "Uploads fail loudly at the point of upload; signed links expire",
            ],
            [
                "Email provider (Resend)",
                "Outbound, optional",
                "Verification, notification digests, invitations",
                "Digest rows stay unsent and are retried; the product stays usable",
            ],
            [
                "Sentry",
                "Outbound, optional",
                "Errors with release, environment and request id",
                "Telemetry is lost; behaviour does not change",
            ],
            [
                "Accounting / ERP of the tenant",
                "Manual, out of scope",
                "Invoice numbers and amounts, exported",
                "The tenant exports CSV and imports it",
            ],
        ],
        widths=[4.0, 3.0, 5.4, 5.2],
    )
    doc.h2("3.3 Design posture")
    doc.bullets(
        [
            "**Tenancy in the database, not in a filter** — every tenant table carries `tenant_id`, "
            "child rows use composite foreign keys on `(tenant_id, id)`, and row-level security "
            "rejects a query that forgot its filter. An application bug therefore cannot return "
            "another tenant's row.",
            "**Deny-wins authorisation** — a member accumulates the grants of their roles and an "
            "explicit deny overrides any allow, so \"manager, but may not close requests\" is "
            "expressible without inventing a mirrored role.",
            "**Two processes, one contract** — the API and the worker share the database package, "
            "so a rule cannot be implemented twice and drift.",
            "**Arabic first, not translated last** — the layout uses logical CSS properties, the "
            "date and number formatting follows the locale, and a test fails the build when a key "
            "exists in one catalogue and not the other.",
            "**Boring, reversible deployment** — images are tagged, the blueprint is in the "
            "repository, and every configuration value that differs between environments is an "
            "environment variable with a documented default.",
        ]
    )


def functions(doc: Doc) -> None:
    doc.h1("4. Product functions")
    doc.p(
        "Nine functional areas cover the operation. Each is listed with the behaviour that makes it "
        "useful rather than merely present, and with the module that implements it, so a reviewer "
        "can trace a promise to code."
    )
    doc.table(
        ["#", "Function", "Behaviour that matters", "Where it lives"],
        [
            [
                "F1",
                "Identity and access",
                "Registration with email verification (skipped in demo mode), sign-in, session "
                "cookie, password reset, invitations, and a deny-wins permission evaluator over "
                "18 capabilities and six system roles plus tenant-defined roles",
                "auth, memberships, roles",
            ],
            [
                "F2",
                "Tenant and site registry",
                "Create a tenant, register properties, buildings, units and assets; every child row "
                "is pinned to its tenant by composite foreign key",
                "organizations, properties, assets",
            ],
            [
                "F3",
                "Request intake and lifecycle",
                "A person files a report with a category, priority and location; the API allocates a "
                "human code (REQ-000123) that is never reused, and moves it through eight states "
                "with the transitions validated server-side",
                "requests",
            ],
            [
                "F4",
                "Triage and assignment",
                "A manager assigns a request, splits it into work orders and assigns a lead and "
                "helpers; optimistic locking stops two managers overwriting each other",
                "work-orders",
            ],
            [
                "F5",
                "Field execution",
                "A technician works the queue, ticks checklist tasks, logs minutes and notes, and "
                "attaches photos; the request status is derived from the jobs, not typed by hand",
                "work-orders, attachments",
            ],
            [
                "F6",
                "Service levels",
                "Policies are versioned; each request gets a clock with a response and a resolution "
                "target scaled by priority, paused while waiting for parts, breached and escalated "
                "by the worker when missed",
                "sla",
            ],
            [
                "F7",
                "Communication",
                "Public comments and internal notes on a request, eight notification types with a "
                "unique dedupe key per recipient, in-app inbox with read state, and batched email",
                "notifications, reminders",
            ],
            [
                "F8",
                "Vendors and money",
                "Vendors submit quotes against a work order; a manager approves; the approved amount "
                "becomes an invoice line with a per-tenant invoice number",
                "vendors, billing",
            ],
            [
                "F9",
                "Reporting and exports",
                "The operations dashboard reports open work, SLA breaches and workload; CSV and "
                "Arabic-aware PDF exports are generated in the worker and downloaded over a signed "
                "link",
                "dashboard, exports",
            ],
        ],
        widths=[0.9, 3.0, 8.4, 3.3],
    )
    doc.h2("4.1 The request lifecycle")
    doc.p(
        "The eight states are the spine of the product, and the allowed transitions are enforced in "
        "one table in the shared package so the API, the worker and the UI cannot disagree about "
        "them."
    )
    doc.table(
        ["State", "Meaning", "Who moves it", "Notes"],
        [
            ["pending", "Filed, not yet triaged", "Manager", "The default; an SLA clock is already running"],
            ["assigned", "Dispatched to a job", "Manager", "Derived when the first work order is created"],
            ["in_progress", "Somebody is working", "Technician", "Satisfies the response target"],
            ["waiting_parts", "Blocked on a part or a vendor", "Technician", "Pauses the SLA clock"],
            ["resolved", "Work done, awaiting confirmation", "Technician / manager", "Starts the resolution follow-up clock"],
            ["closed", "Confirmed done", "Manager or requester", "Auto-closed by the worker after seven days if unconfirmed"],
            ["rejected", "Not a valid report", "Manager", "A reason is required"],
            ["cancelled", "Withdrawn", "Requester or manager", "A reason is required"],
        ],
        widths=[2.6, 4.4, 3.4, 5.2],
    )
    doc.note(
        "Only four of these are settable through the API by a person. The rest are derived by the "
        "aggregator from the work orders, so a request cannot claim to be in progress while every "
        "job under it is still unassigned."
    )


def user_classes(doc: Doc) -> None:
    doc.h1("5. User classes and characteristics")
    doc.p(
        "Who the product is for shapes what it must be like: a technician on a phone in a plant room "
        "and an administrator reconciling invoices have almost nothing in common except the "
        "database. Six classes are distinguished, and the difference between them is authority, not "
        "seniority."
    )
    doc.table(
        ["Class", "Representative role", "Frequency", "What they must be able to do", "What they must not"],
        [
            [
                "Requester",
                "Resident, employee",
                "Occasional",
                "File a report with a photo, follow it, comment, confirm resolution",
                "See another resident's requests or any internal note",
            ],
            [
                "Technician",
                "Field engineer",
                "Daily, on a phone",
                "See the queue, update status, tick checklist, log time, attach evidence",
                "Reassign work or change the SLA",
            ],
            [
                "Team lead",
                "Senior technician",
                "Daily",
                "Everything a technician does, and be the accountable lead on a job",
                "Manage members or approve money",
            ],
            [
                "Manager",
                "Facilities manager",
                "Daily, desktop",
                "Triage, assign, close, watch the SLA queue, approve quotes, export reports",
                "Change roles, billing settings or delete the tenant",
            ],
            [
                "Administrator",
                "Org admin",
                "Weekly",
                "Everything, including members, roles, permission matrix, tenant settings",
                "Nothing inside their own tenant; there is one such role by design",
            ],
            [
                "Vendor",
                "Contractor",
                "Occasional",
                "See the engagements assigned to them and submit a quote",
                "See the tenant's other work, residents, or internal notes",
            ],
            [
                "Auditor",
                "Read-only reviewer",
                "Occasional",
                "Read every request and the reports",
                "Change anything at all",
            ],
        ],
        widths=[2.8, 2.8, 2.4, 4.6, 3.4],
    )
    doc.h2("5.1 Characteristics that drive design decisions")
    doc.bullets(
        [
            "**The requester is often on a phone, in a hurry, and may be technically uninterested.** "
            "Filing a report is three fields and an optional photo; the form does not ask for a "
            "category it can infer, and it never asks for an SLA target the tenant already set.",
            "**The technician is standing up, possibly wearing gloves.** Touch targets are large, "
            "the checklist is a single column, and status changes are one tap with no confirmation "
            "dialog on a reversible action.",
            "**The manager lives in the queue.** Filters persist in the URL so a link can be shared, "
            "and the overdue view is one click from the dashboard rather than a report to be built.",
            "**The administrator is the only class that can lock the tenant out of itself.** The "
            "permission to manage roles is separate from the permission to manage the organisation, "
            "and the last administrator cannot be demoted through the API.",
            "**The auditor exists so that \"read-only\" is a role in the product, not a promise in a "
            "contract.** It is a tenant-defined role with two read permissions and nothing else.",
            "**Nobody is assumed to read English.** Arabic is the default locale, the layout "
            "mirrors through logical CSS properties rather than a second stylesheet, and the "
            "catalogue test fails when the two languages drift.",
        ]
    )


def operating_environment(doc: Doc) -> None:
    doc.h1("6. Operating environment")
    doc.p(
        "The product is used in a browser and operated on managed infrastructure. Both ends are "
        "stated with the versions actually deployed and tested rather than a hopeful minimum."
    )
    doc.h2("6.1 Client environment")
    doc.table(
        ["Item", "Requirement", "Why this floor"],
        [
            ["Browsers", "Chrome / Edge 120+, Firefox 121+, Safari 17+", "Logical CSS properties, `svh` units, `Intl`"],
            ["Screen", "360 px wide minimum, 1440 px typical", "The technician view is the narrow case"],
            ["Connectivity", "Intermittent; the app tolerates a dropped socket", "Plant rooms have poor signal"],
            ["Cookies", "HttpOnly session cookie, `Secure`, `SameSite=Lax`", "The session is not in localStorage"],
            ["JavaScript", "Required (single-page application)", "No server-rendered fallback"],
            ["Locale", "Arabic (default) and English; RTL and LTR", "Both are first-class"],
            ["Accessibility", "Keyboard operable, visible focus, contrast ≥ 4.5:1", "Checked by a dedicated audit step"],
        ],
        widths=[3.4, 7.4, 4.8],
    )
    doc.h2("6.2 Server environment")
    doc.table(
        ["Component", "Runtime", "Detail"],
        [
            ["API", "Node.js 22, Express 5", "Container image, non-root user, single process per instance"],
            ["Worker", "Node.js 22, BullMQ", "Same image base; consumes eight queues with bounded concurrency"],
            ["Database", "PostgreSQL 18", "Row-level security, three roles: owner (DDL), app (DML), discovery (cross-tenant reads for the sweeps)"],
            ["Cache and queues", "Redis 7-compatible", "Sessions, rate-limit counters, job queues; `/health/queues` reports backlog"],
            ["Object storage", "S3-compatible (Cloudflare R2)", "Bucket-scoped token; keys namespaced by tenant"],
            ["Static hosting", "CDN with SPA fallback", "Immutable asset hashes; deep links rewrite to `index.html`"],
            ["Observability", "Sentry + structured logs (pino)", "Release, environment and request id on every event"],
        ],
        widths=[3.2, 4.6, 7.8],
    )
    doc.h2("6.3 Environments")
    doc.table(
        ["Environment", "Purpose", "Data", "Email"],
        [
            ["Local", "Development and the full test suite", "Docker PostgreSQL and Redis, seeded tenants", "Mailpit or disabled"],
            ["Continuous integration", "Typecheck, lint, unit and integration tests", "Throwaway containers per run", "Disabled"],
            ["Production demo", "The public demonstration", "Two seeded demo tenants plus the original pair", "Disabled (`MAIL_DRIVER=none`), demo mode on"],
            ["Customer deployment", "A real tenant", "Real data, backups and PITR", "Enabled with a verified sending domain"],
        ],
        widths=[3.6, 5.2, 4.2, 2.6],
    )
    doc.note(
        "The demo deployment is deliberately configured so that no outbound email is attempted and "
        "new accounts are activated immediately. That is a property of the environment, not of the "
        "code: the same image with mail enabled behaves like the customer deployment."
    )


def constraints(doc: Doc) -> None:
    doc.h1("7. Design and implementation constraints")
    doc.p(
        "Constraints are things the design may not argue with. Each is stated with what it forces, "
        "because a constraint without a consequence is a preference."
    )
    doc.table(
        ["#", "Constraint", "Forces", "Cost accepted"],
        [
            [
                "C1",
                "Multi-tenancy is mandatory and must survive an application bug",
                "`tenant_id` on every tenant table, composite foreign keys, row-level security",
                "Every query runs inside a tenant-scoped transaction; a forgotten context returns nothing",
            ],
            [
                "C2",
                "PostgreSQL is the only stateful store for business data",
                "No search engine, no document store, no second source of truth",
                "Arabic-aware search uses a normalized column plus a trigram index instead of a search service",
            ],
            [
                "C3",
                "The request code must never be reused",
                "A per-tenant counter that only moves forward, allocated in the same transaction as the insert",
                "A deleted request leaves a permanent gap in the series",
            ],
            [
                "C4",
                "Arabic and English are both first-class",
                "Logical CSS properties, `dir` on the document, locale-aware dates and numbers",
                "No left-to-right assumptions anywhere, including charts and PDFs",
            ],
            [
                "C5",
                "Uploads are images only",
                "Magic-byte validation on the server, not the declared MIME type",
                "PDF briefs cannot be attached; the export path covers documents instead",
            ],
            [
                "C6",
                "Sessions live in Redis, not in the browser",
                "HttpOnly cookie plus a server-side session record",
                "A Redis outage is a 503, not a silent logout",
            ],
            [
                "C7",
                "The worker and the API share one contract",
                "One database package, one validation schema",
                "A rule cannot be implemented twice and drift",
            ],
            [
                "C8",
                "Containers run as non-root",
                "Dockerfile user, read-only root filesystem where possible",
                "The app cannot write beside itself; uploads go to the object store",
            ],
            [
                "C9",
                "No plaintext secret is committed",
                "Environment variables only; `.env` is ignored; the blueprint marks secrets `sync: false`",
                "A deploy fails loudly when a secret is missing instead of falling back",
            ],
            [
                "C10",
                "The demo must not send email",
                "`MAIL_DRIVER=none` and demo mode's disabled queues",
                "Verification is skipped; the UI says so",
            ],
        ],
        widths=[1.0, 4.6, 5.0, 5.4],
    )
    doc.h2("7.1 Regulatory and contractual posture")
    doc.p(
        "The product holds personal data of tenants' staff and residents — names, work email "
        "addresses, and the content of maintenance reports. It is designed to hold as little as "
        "possible: no national identifiers, no payment data, no location tracking. Data is scoped to "
        "a tenant and removable on request by deleting the tenant, which cascades. Personal data in "
        "logs and error events is scrubbed by a shared redactor before it leaves the process."
    )
    doc.note(
        "This is not a claim of certification. A production customer deployment would need a data "
        "processing agreement, a retention schedule per tenant and a documented deletion procedure; "
        "the mechanisms above are the technical half of that."
    )


def assumptions(doc: Doc) -> None:
    doc.h1("8. Assumptions and dependencies")
    doc.p(
        "The requirements rest on things that are probably true. Stating them is how a reader knows "
        "where a surprise would come from: each assumption is paired with what happens if it turns "
        "out false."
    )
    doc.table(
        ["#", "Assumption", "If it fails"],
        [
            ["A1", "Tenants have more than one person performing maintenance", "The product still works for one person; assignment and workload views are simply less useful"],
            ["A2", "Photo evidence is a few megapixels, a few hundred kilobytes each", "The upload limit would need chunked or direct-to-storage uploads; today a single request body carries the image"],
            ["A3", "Field staff use a phone, administrators a desktop", "The responsive layout degrades gracefully; nothing is desktop-only in function"],
            ["A4", "Clocks are trustworthy on the server, not the browser", "The server evaluates the SLA, so a wrong client clock cannot move a deadline"],
            ["A5", "A tenant's SLA is expressible as response and resolution targets with priority multipliers and one pause state", "The policy model has to grow; the versioning field is the migration hook for non-pausing windows"],
            ["A6", "Residents and employees share one requester model", "The roles are distinct already (`resident`, `employee`); the split is data, not code"],
            ["A7", "Arabic content is typed, not transliterated", "Search normalization folds hamza and alef forms, which covers the common variants rather than all"],
            ["A8", "The tenant supplies its own email domain for production", "Mail stays disabled and the interface says so, which is what the demo does"],
            ["A9", "Images are enough as evidence", "Documents arrive through exports instead; attachments stay images by constraint C5"],
        ],
        widths=[1.0, 8.6, 6.4],
    )
    doc.h2("8.1 Dependencies")
    doc.table(
        ["#", "Dependency", "Owner", "Failure mode and mitigation"],
        [
            ["D1", "PostgreSQL 18+ with row-level security", "Platform", "Readiness 503; managed PITR backups; restore drill documented"],
            ["D2", "Redis 7-compatible", "Platform", "Sessions and queues unavailable: 503 on authenticated routes, worker backs off"],
            ["D3", "S3-compatible object storage", "Platform", "Uploads fail at the point of upload, never silently; links are short-lived"],
            ["D4", "Transactional email provider", "Platform / tenant", "Notification rows remain unsent and retry; the product is fully usable without email"],
            ["D5", "Error tracking (Sentry)", "Platform", "Telemetry lost; request id still logged locally"],
            ["D6", "Chromium in the API image", "Build", "PDF export fails with a clear error; the request is not corrupted. A stale browser path falls back to the platform search rather than disabling exports"],
            ["D7", "Node.js 22 and pnpm workspace tooling", "Build", "Build fails at install time, before a deploy is attempted"],
            ["D8", "A verified sending domain (production mail only)", "Tenant", "`MAIL_DRIVER=none` keeps sign-up working with immediate activation"],
        ],
        widths=[1.0, 4.6, 2.8, 7.6],
    )


def reference(doc: Doc) -> None:
    doc.h1("9. References")
    doc.p(
        "Standards this document follows, and the project artefacts it relies on. Every path below "
        "exists in the repository at the tagged release."
    )
    doc.h2("9.1 Normative references")
    doc.table(
        ["Reference", "Use in this project"],
        [
            ["ISO/IEC/IEEE 29148:2018 — Requirements engineering", "Section structure and the quality rules for individual requirements"],
            ["ISO/IEC 25010 — Systems and software quality", "The quality-attribute vocabulary used in SoftwareQualityAttributes.docx"],
            ["IEEE 830-1998 — Recommended practice (superseded, kept for section naming familiarity)", "The classic SRS section names the set uses"],
            ["RFC 6749 / 6750 — OAuth 2.0 (context only)", "The vocabulary used when discussing the demo sign-in and API tokens"],
            ["RFC 9110 — HTTP semantics", "Status-code decisions in the API contract"],
            ["OWASP ASVS 4.0 (selected controls)", "Session, access-control and input-validation requirements"],
            ["WCAG 2.1 level AA", "Accessibility requirements and the audit step"],
            ["RFC 9562 — UUIDs (version 7)", "The primary-key convention"],
        ],
        widths=[7.4, 9.2],
    )
    doc.h2("9.2 Project artefacts")
    doc.table(
        ["Artefact", "Location", "What it answers"],
        [
            ["Project log and decision record", "project.md (repository root) and docs/planning/project.md", "Why each choice was made, with the defect that forced it"],
            ["Delivery plan", "Plan.md and docs/planning/Plan.md", "The fifteen phases, their gates and their exit evidence"],
            ["Edge cases", "edgeCases.md", "The enumerated failure modes the rules are written against"],
            ["Architecture notes", "docs/architecture/", "Runtime shape, module boundaries and the storage decision"],
            ["Data model", "docs/database/", "Tables, indexes, policies and the tenancy enforcement"],
            ["Security audit", "docs/security-audit/", "The audit findings and their closure"],
            ["Demo documentation", "docs/demo.md", "Demo tenants, accounts, sandbox and reset procedure"],
            ["Deployment runbook", "docs/deployment/production-demo.md", "Provisioning, the live walkthrough and its evidence"],
            ["Observability", "docs/observability.md", "Logs, metrics and the error-reporting contract"],
            ["Decisions", "docs/decisions/", "Short records of the irreversible calls"],
        ],
        widths=[4.6, 5.8, 6.2],
    )
    doc.h2("9.3 Third-party documentation consulted")
    doc.bullets(
        [
            "PostgreSQL — row-level security policies and `current_setting` semantics.",
            "Drizzle ORM — schema definition, composite foreign keys and migration workflow.",
            "BullMQ — queue design, idempotency and graceful shutdown.",
            "Cloudflare R2 — S3 compatibility, presigned URLs and bucket-scoped tokens.",
            "Resend — transactional sending, domain verification and the reason a test account may only mail its owner.",
            "Sentry — release and environment tagging, and data scrubbing.",
            "TanStack Query and Router — cache invalidation and route-level code splitting.",
            "i18next — namespace structure and locale fallback.",
        ]
    )


def conventions(doc: Doc) -> None:
    doc.h1("10. Document conventions")
    doc.p(
        "Five conventions make this set navigable in print and in the repository. They are stated "
        "once here and used without comment everywhere else."
    )
    doc.h2("10.1 Identifiers")
    doc.table(
        ["Prefix", "Meaning", "Example"],
        [
            ["FR-", "Functional requirement", "FR-034"],
            ["NFR-", "Non-functional requirement", "NFR-012"],
            ["BR-", "Business rule", "BR-007"],
            ["C-", "Design constraint", "C3"],
            ["A- / D-", "Assumption / dependency", "A4, D6"],
            ["T-", "Test case", "T-021"],
            ["F / UC", "Function / use case", "F5, UC-06"],
            ["P", "Delivery phase", "P13"],
        ],
        widths=[3.2, 7.4, 6.0],
    )
    doc.h2("10.2 Requirement language")
    doc.bullets(
        [
            "**Shall** marks a mandatory requirement and is testable.",
            "**Should** marks a goal that may be traded against cost or schedule.",
            "**May** marks something permitted but not required.",
            "Each requirement is one sentence, states one behaviour, and names its verification in the testing document. A requirement that cannot be verified is moved to the assumptions.",
        ]
    )
    doc.h2("10.3 Typography")
    doc.table(
        ["Style", "Used for"],
        [
            ["Bold lead-in. Body text", "A paragraph whose subject is the bold phrase"],
            ["`monospaced`", "Identifiers, paths, environment variables, HTTP verbs and status codes"],
            ["Teal heading level 1", "A numbered chapter"],
            ["Teal heading level 2", "A sub-section inside a chapter"],
            ["Italic caption under a figure", "Figure numbering, `Figure 3.1 — …`"],
            ["Boxed Note paragraph", "A judgement call, a limitation or a caveat the reader should not skim past"],
        ],
        widths=[5.6, 11.0],
    )
    doc.h2("10.4 Dates, numbers and units")
    doc.p(
        "Dates are written as `DD Month YYYY` in prose and ISO 8601 in tables and code. Durations are "
        "given in minutes or days, never in ambiguous units such as \"a working day\". Sizes are "
        "binary (MB = 1 048 576 bytes) and stated as such where a limit is enforced. Currency "
        "amounts are stored as decimal and shown with the tenant's currency code."
    )
    doc.h2("10.5 Cross-references and evidence")
    doc.p(
        "A reference to another document names it by filename, so a bare `Testing_Document.docx` "
        "resolves in the deliverables folder. Where a claim is backed by something executable, the "
        "text names it — a migration, a route, a test file or a deployment check — instead of "
        "asserting that it works. Anything designed but not built is marked as such in the same "
        "paragraph."
    )
