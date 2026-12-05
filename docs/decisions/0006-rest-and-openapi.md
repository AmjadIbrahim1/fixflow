# ADR 0006 — REST + OpenAPI, not tRPC

- **Status:** accepted (2026-11-26)
- **Deciders:** the owner (decision D1)
- **Related:** `packages/contracts`, `apps/api/src/openapi/`, `docs/api/conventions.md`

## Context

The web app is the first client, not the only possible one. The product is a
portfolio piece: a reviewer should be able to open a URL and exercise the API, and
an integration should be possible without reading the client source. Contracts
must be validated at runtime, because they are the tenant boundary.

## Decision

**REST under `/api/v1`, with Zod schemas as the single contract** that generate an
OpenAPI 3.1 document (`zod-to-openapi`), served as Swagger UI at `/api/v1/docs` and
as JSON at `/api/v1/openapi.json`. A typed client type is generated from the
document (`openapi-typescript`) and is git-ignored in development, generated in CI.

Rules that follow:

- **The envelope is fixed:** `{ error: { code, message, details?, requestId } }`
  for failures, a named object for successes (`{ requests, nextCursor }`,
  `{ organization }`, …). Codes are stable; prose is not.
- **Tenant identity is never in the body or query.** Zod schemas are `.strict()`,
  and a stray `tenant_id`/`tenantId` is refused with `400 TENANT_IN_BODY` before
  any route runs.
- **Lists are keyset-paginated** (`limit` + opaque `cursor`), never offset, so a
  queue does not skip a row when something is inserted mid-scroll.
- **Every response carries `x-request-id`**, echoed from the request when the
  client supplied a valid one, and it is the id in the error envelope and in the
  logs.

## Consequences

- `curl` and Swagger are first-class ways to use the product; the E2E suite drives
  the same endpoints the browser does.
- The document cannot drift from the runtime validation: both come from one schema.
- The cost versus tRPC: no compile-time end-to-end inference. The generated types
  cover the request/response shapes; the services are typed internally anyway.

## Alternatives rejected

- **tRPC.** Excellent for a single TypeScript client, but it hides the contract
  inside the client package, makes an OpenAPI document an afterthought, and gives a
  reviewer nothing to open in a browser.
- **GraphQL.** The screens are query-shaped, not graph-shaped; the permission
  model is per-operation, which REST expresses directly.
