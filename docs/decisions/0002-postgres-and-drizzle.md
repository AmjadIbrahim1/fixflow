# ADR 0002 — PostgreSQL + Drizzle ORM, one driver

- **Status:** accepted (2026-11-26)
- **Deciders:** the owner and the implementer
- **Related:** `packages/db`, `docs/planning/Plan.md` §1 (Global Constraint 2)

## Context

The product's hard requirements are relational and database-enforced: per-tenant
isolation that a forgotten `WHERE` cannot defeat, composite foreign keys that make
a cross-tenant child row impossible, and money stored as `numeric(12,2)`. Those are
PostgreSQL features, not application features, so the database has to be the
enforcement point rather than a storage detail.

The team is one person writing TypeScript end to end; a second query language
(SQL strings scattered through services) would be a second place for a tenant
predicate to be forgotten.

## Decision

**PostgreSQL 17** is the only store for domain data. **Drizzle ORM** is the only
ORM and **`pg`** the only driver. Schema, migrations, the client, the bootstrap
SQL, and the tenant transaction wrapper all live in `packages/db`, because both the
API and the worker need them and a shared package is the only place that makes
that structural.

Two build details follow from the decision and are documented in the code:

- `drizzle.config.ts` points at the **compiled** schema (`dist/schema/drizzle-schema.js`)
  and `generate` builds first: drizzle-kit's CJS require hook cannot resolve
  NodeNext `.js`-suffixed imports against `.ts` sources.
- Migrations are applied by a runner (`node packages/db/dist/migrate.js`), not at
  boot, and the runtime role (`fixflow_app`, `NOBYPASSRLS`) is created by the same
  runner.

## Consequences

- Row-level security, composite FKs, partial unique indexes, and `jsonb` settings
  are available and used; the schema is the specification.
- Money is `numeric` and travels as a decimal string; it is parsed to integer
  minor units for arithmetic (`packages/shared/src/invoice-status.ts`).
- Drizzle gives typed queries without a runtime schema fetch; the cost is that
  advanced SQL is written as `sql\`\`` fragments in a handful of places (RLS
  policies, counters, the search predicate).

## Alternatives rejected

- **Prisma.** Migrations are opaque, and the RLS bootstrap SQL would live beside a
  schema the ORM owns.
- **Raw SQL everywhere.** Readable, but a tenant predicate in 40 hand-written
  queries is 40 chances to forget one — which is exactly what RLS exists to make
  survivable, not to excuse.
- **MongoDB.** The invariants above (composite FKs, atomic multi-row transitions)
  are the product.
