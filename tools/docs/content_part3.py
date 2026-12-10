"""Delivery, testing and user-facing documents (part 3)."""

from __future__ import annotations

from srs_style import Doc


def implementation_plan(doc: Doc) -> None:
    doc.h1("1. Implementation plan")
    doc.p(
        "The product was built in fifteen phases. Each phase ended with a gate that had to pass "
        "before the next one started, and the gates were chosen so that a phase could not be "
        "\"done\" while its own promise was untested. This document is the plan; the log with every "
        "defect and reversal is in ProjectDocumentation.docx."
    )
    doc.h2("1.1 Phases and gates")
    doc.table(
        ["Phase", "Theme", "Delivered", "Exit gate"],
        [
            ["P1", "Foundation", "Monorepo, tooling, configuration schema, logging", "Typecheck, lint and format enforced in one command"],
            ["P2", "Database and tenancy", "Schema, migrations, row-level security, roles", "A test proves cross-tenant reads return nothing through the runtime role"],
            ["P3", "Identity", "Registration, verification, sessions, password reset", "A stranger can register and sign in; the session survives a restart"],
            ["P4", "Registry", "Properties, buildings, units, assets, categories", "The hierarchy is navigable and tenant-scoped"],
            ["P5", "Requests", "Intake, codes, lifecycle table, comments", "A request code is unique and never reused"],
            ["P6", "Execution", "Work orders, assignments, checklist, work logs", "Concurrent edits produce 409, not a lost update"],
            ["P7", "Service levels", "Policies, clocks, breach, escalation", "A breach is recorded once per level"],
            ["P8", "Communication", "Notifications, dedupe keys, digest, reminders", "A retried consumer does not duplicate a notification"],
            ["P9", "Reporting and storage", "Dashboard, CSV and Arabic PDF exports, attachments", "An Arabic PDF export renders as an Arabic document, and a retried export job sends nothing twice"],
            ["P10", "Administration", "Members, roles, permission matrix, tenant settings", "The last administrator cannot be demoted"],
            ["P11", "Money", "Vendors, quotes, invoices", "An approved quote becomes exactly one invoice line"],
            ["P12", "Planned maintenance", "Recurring schedules and their runs", "A schedule materialises once per period"],
            ["P13", "Hardening and launch", "Security audit, load review, demo, production deployment", "A person signs in on the deployed origin and completes a walkthrough"],
            ["P14", "Demo data", "Two seeded tenants, attachments, notifications", "A second run adds nothing; purge leaves other tenants alone"],
            ["P15", "Demo onboarding", "Demo mode, auto-verified signup, the notice", "A stranger signs up from a browser and is told why no mail arrives"],
        ],
        widths=[1.2, 3.0, 6.6, 6.0],
    )
    doc.h2("1.2 Sequencing rules")
    doc.bullets(
        [
            "**A gate is a command that was run, not a claim.** Every phase exit names the command and its result; where a test was flaky, the log says so and records the re-run.",
            "**No phase may weaken a previous guarantee.** A feature that needed a tenant boundary bypass was redesigned, not granted an exception.",
            "**Security before money, money before breadth.** The permission model is settled before the screens that depend on it.",
            "**The demo is a feature with tests.** The seeded dataset, the sandbox and the banner are held to the same gates as the product.",
        ]
    )
    doc.h2("1.3 What the plan deliberately does not do")
    doc.p(
        "No phase delivers a screen without its states: empty, loading and error are part of the "
        "definition of done for a view, which is why the last hardening phases found so little "
        "rework. Conversely, no phase delivers a rule without a test that runs the race rather than "
        "the happy path, and that decision is what makes the concurrency requirements in "
        "Business Rules verifiable at all."
    )


def deployment(doc: Doc) -> None:
    doc.h1("1. Deployment plan")
    doc.p(
        "One static front end, two container services, one managed database and one object store. "
        "The plan below is what is actually deployed for the public demo; a customer deployment "
        "differs only in the values."
    )
    doc.h2("1.1 Topology")
    doc.table(
        ["Component", "Platform", "Detail"],
        [
            ["Web", "Vercel", "Static build, SPA fallback rewrite, security headers; Node 22 build runtime"],
            ["API", "Render", "Container image `fixflow-api`, Virginia, 1 CPU / 2 GB, health check on `/health/ready`"],
            ["Worker", "Render", "Container image `fixflow-worker`, no inbound port, 8 queue consumers"],
            ["Database", "Neon", "PostgreSQL 18, us-east-2, owner / app / discovery roles applied by a migration step"],
            ["Cache and queues", "Managed Redis", "Sessions, rate limits, BullMQ; `noeviction` policy"],
            ["Object storage", "Cloudflare R2", "Bucket `fixflow-uploads`, bucket-scoped token, tenant-namespaced keys"],
            ["Error tracking", "Sentry", "Three projects — API, worker, web — each with its own DSN"],
        ],
        widths=[3.0, 3.0, 10.4],
    )
    doc.h2("1.2 Configuration")
    doc.table(
        ["Variable", "Service", "Purpose", "Failure if missing"],
        [
            ["`DATABASE_URL`", "API, worker", "Owner connection used for migrations and grants", "Boot refuses"],
            ["`DATABASE_URL_APP`", "API", "Runtime role; RLS applies", "Boot refuses"],
            ["`DATABASE_URL_DISCOVERY`", "worker", "Cross-tenant id discovery for sweeps", "Sweeps return nothing"],
            ["`REDIS_URL`", "API, worker", "Sessions, rate limits, queues", "Boot refuses"],
            ["`SESSION_SECRET`", "API", "Cookie signing", "Boot refuses"],
            ["`STORAGE_DRIVER` + R2 values", "API, worker", "Attachments and exports", "Uploads and exports fail explicitly"],
            ["`MAIL_DRIVER`, `MAIL_FROM`, `RESEND_API_KEY`", "worker", "Outbound email", "Rows stay unsent; the product keeps working"],
            ["`DEMO_MODE`", "API, worker", "Auto-verified signup, disabled mail queues, sandbox", "Signup requires an inbox"],
            ["`SENTRY_DSN`, `SENTRY_ENVIRONMENT`, `RELEASE_VERSION`", "API, worker, web", "Attributable error reports", "Telemetry unattributed or absent"],
            ["`VITE_*` equivalents", "web", "Baked into the bundle at build time", "The build is silent about its environment"],
        ],
        widths=[4.4, 2.6, 5.4, 4.0],
    )
    doc.h2("1.3 Procedure")
    doc.numbered(
        [
            "Provision the database; apply roles, migrations and the permission catalogue.",
            "Provision Redis and the bucket; create a bucket-scoped token, never an account-wide key.",
            "Build and tag both images with the release version; push to the registry.",
            "Apply the infrastructure definition, then set the secret variables `sync: false` cannot hold.",
            "Deploy the API; wait for `/health/ready` to answer `{database: ok, redis: ok}`.",
            "Deploy the worker; confirm the log shows its eight consumers bound.",
            "Deploy the web build; confirm the SPA fallback answers a deep link with 200 and the security headers are present.",
            "Seed the demo tenants if this is the demo environment, then run the isolation walkthrough.",
            "Point error tracking at the release and confirm one real event carries the release and environment tags.",
        ]
    )
    doc.h2("1.4 Rollback")
    doc.p(
        "Images are tagged, so a rollback is a redeploy of the previous tag; the database is the part "
        "that is not automatically reversible, which is why every migration in the repository is "
        "additive and a destructive change is a separate, reviewed step. The blueprint records the "
        "desired state, so a manual change in the console is drift rather than truth."
    )
    doc.note(
        "One operational trap worth recording: the platform's blueprint does not re-apply on every "
        "push to the repository. A change to the infrastructure definition needs an explicit plan "
        "and approval, otherwise the deployed environment keeps the old values while the file looks "
        "correct. It caught this project once."
    )


def testing(doc: Doc) -> None:
    doc.h1("1. Testing document")
    doc.p(
        "What is tested, how, and what the last full run actually reported. Numbers here are from a "
        "real run at the tagged release, not an aspiration."
    )
    doc.h2("1.1 Layers")
    doc.table(
        ["Layer", "Tool", "What it proves", "Count"],
        [
            ["Unit", "Vitest", "Pure rules: lifecycle, permissions, SLA arithmetic, reminder windows, formatters", "≈ 900"],
            ["Database integration", "Vitest + Testcontainers", "Schema, constraints, RLS policies, allocators, idempotency", "229 in `packages/db`"],
            ["API integration", "Vitest + real database", "Routes, authorisation, tenancy, error contract, exports", "611 in `apps/api`"],
            ["Component", "Vitest + Testing Library", "States, accessibility roles, i18n parity, the demo banner", "337 in `apps/web`"],
            ["Worker", "Vitest + fake queues", "Consumers, dedupe, batching, suppressed mail", "99 in `apps/worker`"],
            ["End to end", "Playwright", "The journeys a person performs, against a seeded tenant", "Run separately"],
        ],
        widths=[2.8, 4.0, 7.6, 2.4],
    )
    doc.h2("1.2 Last full run")
    doc.table(
        ["Package", "Files", "Tests"],
        [
            ["`packages/shared`", "20", "197"],
            ["`packages/contracts`", "1", "6"],
            ["`packages/db`", "26", "229"],
            ["`apps/api`", "67", "611"],
            ["`apps/web`", "51", "337"],
            ["`apps/worker`", "18", "99"],
            ["Total", "183", "1 479"],
        ],
        widths=[5.0, 3.0, 3.0],
    )
    doc.p(
        "All six packages pass, together with typecheck across seven, lint across seven, the "
        "formatting check and the unused-export check. The gates are one command each and are run "
        "in that order before a push."
    )
    doc.h2("1.3 The cases that matter most")
    doc.table(
        ["Test", "What it forces"],
        [
            ["Cross-tenant read through the runtime role", "A query inside tenant A's context returns nothing of tenant B's, and a query with no context returns nothing at all"],
            ["Request code after deleting the newest request", "The next code skips the gap: the series never rewinds"],
            ["Two concurrent work order edits", "One wins, the other receives 409 with the current version"],
            ["A consumer delivered twice", "One notification, one email, one processed job"],
            ["A retried invoice creation", "One invoice number, one line"],
            ["The demo seed run twice", "Identical counts; a purge leaves another tenant untouched"],
            ["An attachment whose bytes are missing", "The seed refuses to create the row rather than shipping a broken image"],
            ["A role disabled mid-session", "It grants nothing, including its denies"],
            ["Catalogue parity", "A translation key that exists in one language and not the other fails the build"],
        ],
        widths=[5.6, 11.0],
    )
    doc.h2("1.4 What is not covered")
    doc.bullets(
        [
            "**Load and soak.** The query plans and indexes were reviewed and an explicit load profile is stated in the non-functional requirements, but no sustained load test has been run.",
            "**Penetration testing.** The OWASP-derived checks were applied in review; a paid dynamic scan has not been performed.",
            "**Cross-browser visual regression.** Behaviour is covered by the e2e suite in Chromium; the other engines are supported but not pixel-tested.",
            "**Mail delivery end to end.** The demo runs with mail disabled by design, so delivery is verified at the transport boundary rather than through a real inbox.",
        ]
    )
    doc.note(
        "One honest note from the log: the first full run of the suite had a single database test "
        "fail in `beforeAll` because the container's exposed port was not mapped yet. It passed "
        "alone and the re-run was green, so the flake is recorded rather than hidden."
    )


def user_docs(doc: Doc) -> None:
    doc.h1("1. User documentation")
    doc.p(
        "What each person needs to know to use FixFlow in their own role. The manual with screens and "
        "step-by-step walkthroughs is User Manual.docx; this document is the orientation."
    )
    doc.h2("1.1 Getting in")
    doc.table(
        ["Situation", "What happens"],
        [
            ["You were invited by an administrator", "Open the invitation link, choose a password, and you land in the workspace with the roles you were granted"],
            ["You are creating a workspace", "Register, then create the organisation; you become its first administrator"],
            ["You cannot sign in", "Use the reset link; the reply is the same whether or not the address exists"],
            ["This is the demo deployment", "Accounts are activated immediately and no email is sent; the banner at the top says so"],
        ],
        widths=[5.6, 11.0],
    )
    doc.h2("1.2 The five screens you will use")
    doc.table(
        ["Screen", "What it is for", "Who lives here"],
        [
            ["Dashboard", "Open work, breaches, workload, resolution trend", "Managers and administrators"],
            ["Requests", "The queue: filter, open, comment, assign, close", "Everybody"],
            ["My work", "Assigned jobs with the checklist and the time log", "Technicians"],
            ["Service levels", "Overdue queue and policy editor", "Managers"],
            ["Settings", "Members, roles, permissions, tenant details", "Administrators"],
        ],
        widths=[3.0, 8.2, 5.4],
    )
    doc.h2("1.3 Vocabulary in the interface")
    doc.table(
        ["Term", "Means"],
        [
            ["Request", "A maintenance report. It has a permanent code like REQ-000123"],
            ["Work order", "One job on a request: assigned, scheduled, completed on its own"],
            ["Task", "A line on a job's checklist"],
            ["Resolved", "The work is done and somebody must confirm it"],
            ["Closed", "Confirmed done. Closes automatically after seven unconfirmed days"],
            ["Breach", "A target in the service-level agreement was missed"],
            ["Internal note", "A comment staff can see and requesters cannot"],
        ],
        widths=[4.0, 12.6],
    )
    doc.h2("1.4 Five things that surprise people")
    doc.numbered(
        [
            "A request's status is not typed by hand once it has jobs — the jobs decide it. Closing the last job moves the request to Resolved.",
            "A request code never changes and is never reused, even if the request is deleted. Quote it in emails and on the phone.",
            "Waiting for parts pauses the clock. The time is recorded, so a breach is measured against working time, not wall time.",
            "The comment box has two modes. An internal note never reaches the requester and never appears in an email.",
            "Your permissions are the union of your roles, minus any deny. If a button is missing, it is a role question, not a bug.",
        ]
    )


def user_manual(doc: Doc) -> None:
    doc.h1("1. User manual")
    doc.p(
        "A task-oriented walkthrough. Each section is something a person does, in the order they "
        "would do it, with the states to expect."
    )
    doc.h2("1.1 File a maintenance request")
    doc.numbered(
        [
            "Open **Requests** and choose **New request**.",
            "Pick the property and, if you know it, the unit. The location is recorded as it is today, so a later move does not rewrite history.",
            "Choose a category and a priority. The category decides the default priority, and the priority decides how tight the promise becomes.",
            "Describe the problem in your own words. One sentence naming the symptom is more useful than a paragraph of context.",
            "Attach a photo if you have one. Images only; it is validated before it is stored.",
            "Submit. You receive a code such as **REQ-000123** — quote it in any follow-up.",
        ]
    )
    doc.h2("1.2 Follow and comment")
    doc.p(
        "The request page shows the timeline, the public comments and the current promise. Anyone in "
        "the tenant with the right to see the request can comment. Staff can switch a comment to "
        "**internal**; that note is visible to staff only and is excluded from every notification "
        "and email."
    )
    doc.h2("1.3 Triage and assign (manager)")
    doc.numbered(
        [
            "Open the queue and filter by status, priority or site.",
            "Open a pending request and choose **Assign**.",
            "Create a work order with a title that says what will be done — this is what the technician reads.",
            "Pick a lead and, optionally, a helper. A technician cannot hold two live assignments on the same job.",
            "Set a schedule if the site needs an appointment window.",
            "Save. The request becomes **Assigned** and the technician sees it in **My work**.",
        ]
    )
    doc.h2("1.4 Work a job (technician)")
    doc.numbered(
        [
            "Open **My work**. Jobs are ordered by schedule, then priority.",
            "Press **Start** when you arrive. This satisfies the response target and the clock notices.",
            "Tick checklist items as you complete them. Nothing stops you ticking them out of order, but the list is the plan.",
            "Log your time: minutes and a short note. The note is what a manager reads when a job overruns.",
            "If you are waiting for a part, set **Waiting for parts**. This pauses the clock and records how long.",
            "When the work is done, attach a photo and press **Complete**. The request moves to **Resolved**.",
        ]
    )
    doc.h2("1.5 Close a request (manager or requester)")
    doc.p(
        "Resolved means \"somebody did the work\". Closing means \"we agree it is done\". The requester "
        "usually confirms; a manager can close on their behalf with a reason. If nobody confirms "
        "within seven days the worker closes it and records that it did."
    )
    doc.h2("1.6 Manage people and rights (administrator)")
    doc.numbered(
        [
            "Open **Settings → Members**. Invite by email and choose the roles the person needs.",
            "Open **Settings → Roles** to see what each role grants.",
            "The matrix shows every permission, allowed or denied. A deny always wins over an allow from another role.",
            "The last administrator cannot be removed or demoted; the product refuses rather than locking the tenant out.",
            "Create a tenant role when a real job needs a mix the system roles do not express — an auditor with two read permissions, for example.",
        ]
    )
    doc.h2("1.7 Export")
    doc.p(
        "Choose **Export** on the queue or on an invoice. CSV opens anywhere; the PDF is rendered "
        "with the right direction and font for the language you are reading in, so an Arabic report "
        "is an Arabic document rather than mirrored text. Both downloads use a short-lived link."
    )


def project_doc(doc: Doc) -> None:
    doc.h1("1. Project documentation")
    doc.p(
        "The record of how the product was built: what was attempted, what broke, and what changed as "
        "a result. It exists because a specification that only shows the finished shape teaches a "
        "reader nothing about the decisions that produced it."
    )
    doc.h2("1.1 Engineering evidence")
    doc.table(
        ["Signal", "Value at the tagged release"],
        [
            ["Source packages", "7 (5 packages, 3 applications minus presets)"],
            ["Tests / test files", "1 479 / 183"],
            ["Gates", "typecheck ×7, lint ×7, formatting, unused-export check, full suite"],
            ["Live environments", "One public demo: web, API, worker, database, storage, error tracking"],
            ["Migrations", "Every schema change is a migration in the repository"],
            ["Documentation set", "This folder plus `docs/` (architecture, database, security audit, deployment, demo)"],
        ],
        widths=[4.6, 12.0],
    )
    doc.h2("1.2 Defects that changed the design")
    doc.table(
        ["Defect", "What it revealed", "Change"],
        [
            ["A second copy of the request lifecycle table", "Two implementations of one rule drift silently", "The table moved into the shared package; duplicates removed"],
            ["Two tenant filters missing in a new repository", "A service-layer check cannot be the only boundary", "Row-level security added, and the tests query through the runtime role"],
            ["A retried email consumer sent twice", "Queue delivery is at-least-once, not once", "`processed_jobs` claims plus per-recipient dedupe keys"],
            ["A duplicated invoice number under concurrency", "`max(number) + 1` is not an allocator", "A per-tenant counter incremented inside the insert transaction"],
            ["Deep links answered 404 on the deployed host", "The static host needs an explicit SPA fallback", "A catch-all rewrite plus a test that asserts the file contains it"],
            ["Signup produced an account nobody could use", "A green pipeline can miss an environment interaction", "Demo mode enabled; the UI states the mail state"],
        ],
        widths=[4.4, 6.0, 6.2],
    )
    doc.h2("1.3 Practices worth keeping")
    doc.bullets(
        [
            "**Every phase ends with a command, not an opinion.** \"Done\" is a `pnpm test` exit code and a screenshot from the deployed origin.",
            "**A defect gets a test in the same commit.** Six of the seven defects above are now a named case in the suite.",
            "**The log records reversals.** Two features were removed rather than shipped half-working; the entries say why, so nobody re-proposes them by accident.",
            "**The demo is held to the product's standard.** It has its own integration suite, its own purge guard, and its own wording in the interface.",
        ]
    )


def proposal(doc: Doc) -> None:
    doc.h1("1. Proposal")
    doc.p(
        "A facilities team runs its maintenance on a spreadsheet, a group chat and a shared inbox. "
        "Reports arrive as photographs with no address, jobs are assigned by asking who is free, and "
        "the service-level agreement exists in a contract that nobody can measure against. FixFlow "
        "exists to replace exactly those three tools with one that understands the work."
    )
    doc.h2("1.1 The problem, concretely")
    doc.table(
        ["Today", "Cost", "What FixFlow does instead"],
        [
            ["A report arrives as a chat message", "The address, the category and the reporter are re-typed; the same defect is reported twice", "One form: location, category, priority, one photo. Every request has a permanent code"],
            ["Assignment happens by asking", "The wrong person travels; nobody can say who is accountable", "A work order with a named lead and, if needed, helpers — and an auditable trail"],
            ["The SLA lives in a contract", "Breaches are discovered at the quarterly review", "A clock per request, paused when waiting for parts, escalated when missed"],
            ["Evidence is a photo in a chat thread", "Nobody can find the picture of the leak six months later", "The photo belongs to the request, scoped and permissioned"],
            ["Reporting is a monthly spreadsheet", "Numbers are reconstructed by hand and disagree with the system", "A dashboard computed from the same rows, exportable as CSV or an Arabic-correct PDF"],
        ],
        widths=[4.4, 5.6, 6.6],
    )
    doc.h2("1.2 What makes this implementation credible")
    doc.bullets(
        [
            "**Multi-tenancy is enforced by the database, not by care.** Row-level security plus composite foreign keys mean a forgotten filter returns nothing rather than somebody else's data — and the suite proves it by querying as the runtime role.",
            "**Authorisation is deny-wins over a permission catalogue**, so the six shipped roles are a starting point rather than a ceiling; a tenant can add an auditor with two read permissions and nothing else.",
            "**The Arabic experience is designed, not translated.** Right-to-left layout uses logical properties, the PDF export is a real Arabic document, and a build-time check fails when a translation key is missing from one language.",
            "**The hard parts are tested, not asserted.** Concurrent edits, retried jobs, duplicate invoice numbers, a deleted request's code, cross-tenant reads: nine cases that each run the failure rather than the happy path.",
            "**It is deployed and observable.** A public demo with seeded tenants, error tracking tagged by release, health endpoints that name the dependency that is down.",
        ]
    )
    doc.h2("1.3 Scope of this proposal")
    doc.table(
        ["Included", "Excluded"],
        [
            ["Everything listed in Product Functions (nine areas)", "Native mobile applications"],
            ["Seed and demo tooling, and the sandbox tenant", "Payments and procurement"],
            ["CSV and PDF exports", "IoT and building-system integration"],
            ["Deployment to managed infrastructure", "Marketplace of contractors"],
        ],
        widths=[7.6, 9.0],
    )
    doc.h2("1.4 Delivery and risk")
    doc.p(
        "Fifteen phases were delivered; the delivery record is in Implementation Plan.docx and the "
        "incidents are in Project Documentation.docx. The two risks that remain are commercial "
        "rather than technical: a customer deployment needs a verified sending domain before email "
        "can be enabled, and it needs a point-in-time restore confirmed for its own database. Both "
        "are configuration, both are documented as prerequisites, and neither blocks the product "
        "from being evaluated today."
    )


def risk(doc: Doc) -> None:
    doc.h1("1. Risk register")
    doc.p(
        "Ten risks, scored before mitigation. The register is about the project and the product, not "
        "a generic list: each row names the mechanism that would fail."
    )
    doc.table(
        ["#", "Risk", "L×I", "Mitigation in place", "Residual"],
        [
            [
                "R1",
                "A tenancy defect exposes one tenant's data to another",
                "M × Very high",
                "Row-level security, composite foreign keys, runtime role that cannot bypass the policy, cross-tenant integration tests",
                "Low",
            ],
            [
                "R2",
                "A retried job duplicates a notification, an email or an invoice",
                "H × High",
                "`processed_jobs` claims, per-recipient dedupe keys, counters allocated inside the insert transaction",
                "Low",
            ],
            [
                "R3",
                "A migration locks a large table during a deploy",
                "M × Medium",
                "Additive migrations only; concurrent index creation; destructive changes are separate reviewed steps",
                "Low",
            ],
            [
                "R4",
                "Email cannot be enabled because the domain is unverified",
                "High × Medium",
                "Mail stays disabled by configuration; the interface says so; the product is usable without it",
                "Medium — commercial",
            ],
            [
                "R5",
                "A dependency outage shows a hang instead of a clear error",
                "M × High",
                "One retry on Redis, explicit 503 codes, readiness probing",
                "Low",
            ],
            [
                "R6",
                "Arabic rendering breaks in a PDF or a chart",
                "M × Medium",
                "Logical properties, locale-aware formatters, a real Arabic PDF export in the walkthrough",
                "Low",
            ],
            [
                "R7",
                "The deployed configuration drifts from the repository",
                "M × Medium",
                "Infrastructure definition in the repo; secrets `sync: false`; drift requires an explicit plan and approval",
                "Medium",
            ],
            [
                "R8",
                "A newcomer breaks an invariant they cannot see",
                "M × Medium",
                "Business rules document, shared lifecycle and permission tables, tests named after the rule",
                "Low",
            ],
            [
                "R9",
                "Queue backlog grows unnoticed and reminders stop",
                "M × Medium",
                "`/health/queues` reports backlog per queue; each consumer is bounded and independently scalable",
                "Low",
            ],
            [
                "R10",
                "Demo data is mistaken for customer data, or overwritten by a seed",
                "L × High",
                "Two fixed slugs, fixed ids, a purge that refuses a mismatched id, and a production guard on the seed command",
                "Low",
            ],
        ],
        widths=[0.9, 5.0, 2.0, 6.4, 2.3],
    )


def glossary(doc: Doc) -> None:
    doc.h1("1. Glossary")
    doc.table(
        ["Term", "Definition"],
        [
            ["Tenant", "One organisation and all data belonging to it. Every tenant-scoped row carries `tenant_id`"],
            ["Membership", "The link between a person and a tenant. Permissions attach to the membership, not the user"],
            ["Role", "A named bundle of permission grants. Six ship with the product; a tenant may add its own"],
            ["Permission", "A code-level capability such as `request.close`. Deny wins over allow"],
            ["Request", "A maintenance report with a permanent code (REQ-000123) and a lifecycle of eight states"],
            ["Work order", "One job on a request, with a lead, optional helpers, a checklist and time logs"],
            ["Task", "A checklist line inside a work order"],
            ["SLA policy", "A versioned definition of response and resolution targets and their priority multipliers"],
            ["SLA instance", "The clock for one request, pinned to the policy version in force when it was filed"],
            ["Breach", "A missed target, recorded once per escalation level"],
            ["Internal note", "A comment visible to staff only; excluded from every notification and email"],
            ["Dedupe key", "The unique string that makes a retried notification a no-op"],
            ["Row-level security", "A database policy that restricts which rows a role may see, applied per transaction"],
            ["Composite foreign key", "A key referencing `(tenant_id, id)`, which makes a cross-tenant reference impossible"],
            ["Idempotent", "Safe to run twice: the second run changes nothing"],
            ["Sandbox tenant", "A temporary demo workspace created on request and removed after a fixed period"],
        ],
        widths=[3.6, 13.0],
    )


def release_notes(doc: Doc) -> None:
    doc.h1("1. Release notes")
    doc.h2("1.1 v0.3.1 — the demonstrable release")
    doc.bullets(
        [
            "**Evaluation:** two seeded tenants (Acme Technology Solutions, Horizon Creative Agency) with 18 people across the real roles, 8 sites, 80 requests in every supported state, 58 work orders, comments, 16 real image attachments and a mix of read and unread notifications.",
            "**Onboarding:** demo mode activates accounts immediately and the interface states that no email is sent; a banner on every page explains why, in both languages.",
            "**Tenancy:** row-level security proven through the runtime role; a cross-tenant read answers 404 in both directions.",
            "**Operations:** dashboard, overdue queue, technician workspace, roles and permissions matrix, vendors and quotes, invoices, preventive schedules.",
            "**Reporting:** CSV and Arabic-correct PDF exports behind signed links.",
            "**Observability:** error tracking on all three processes, tagged with release and environment; one real production event is recorded with its request id.",
            "**Quality:** 1 479 tests across 183 files, plus typecheck and lint across seven packages.",
        ]
    )
    doc.h2("1.2 Known limitations at this release")
    doc.table(
        ["Limitation", "Reason", "Impact"],
        [
            ["No outbound email on the demo", "No verified sending domain; the demo would send nothing and block sign-up", "Accounts activate immediately; the UI says so"],
            ["Web stack traces are minified", "The release deliberately publishes no source maps, because a map ships the original source", "An error shows a minified frame until maps are uploaded to the tracker only"],
            ["No load or penetration test", "Neither has been commissioned", "Requirements and query plans are documented; the evidence is not yet there"],
            ["English and Arabic only", "Two catalogues verified by a parity test", "A third language is a translation task, not a code change"],
        ],
        widths=[4.6, 6.4, 5.6],
    )
