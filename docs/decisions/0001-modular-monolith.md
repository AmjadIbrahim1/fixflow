# ADR 0001 — A modular monolith, not microservices

- **Status:** accepted (2026-11-26)
- **Deciders:** the owner and the implementer
- **Related:** `docs/planning/floor plan.md` §3, `docs/planning/Plan.md` §0.2

## Context

FixFlow is one product with one team and one deploy target: a portfolio build that
has to be readable end to end. The domain has three clearly separable kinds of
work — an HTTP API, a background worker, a browser client — but they are the same
application: the same schema, the same permission model, the same contracts.

Splitting by domain (a property service, a billing service, a notification
service) would put an HTTP boundary inside transactions that must be atomic. Two
examples from the code: a request's status and the notification that announces it
are written in **one** transaction, and an SLA escalation writes its escalations,
its notification rows, and its realtime hint on the strength of one tenant scan.

## Decision

One pnpm workspace, three deployable processes — `apps/api`, `apps/worker`,
`apps/web` — and four shared packages (`contracts`, `db`, `shared`, `config`). The
processes are **separate because their failure and scaling profiles differ**, not
because their domains do:

- the API must answer a request in milliseconds and must never wait for SMTP;
- the worker must survive a job that takes ninety seconds and must not take the
  HTTP server down with it;
- the web app is a static bundle.

## Consequences

- A transaction can span "the request row, its clock, its timeline, its
  notification" with no distributed-consistency machinery.
- One `pnpm -r` command typechecks, lints, tests, and builds everything.
- The worker imports the same `@fixflow/db` schema as the API, so a migration
  cannot be correct for one process and wrong for the other.
- The obvious cost: the API process ships code paths only the worker runs. It is
  paid down by keeping processors in `apps/worker/src/processors` and by a pruned
  `pnpm deploy` runtime (ADR not needed; see `docs/deployment/docker.md`).

## Alternatives rejected

- **Microservices by domain.** Would need sagas for status + notification and for
  escalation + email, for a product whose whole value is a consistent audit trail.
- **A single process with a job pool.** A saturated queue or a crashing job would
  take authentication down with it; the worker already runs a five-minute scan and
  a sixty-second SLA scan that must survive independently.
