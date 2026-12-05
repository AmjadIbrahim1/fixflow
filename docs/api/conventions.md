# API conventions

Everything below is a contract, not a preference. The generated document at
`/api/v1/openapi.json` (Swagger UI at `/api/v1/docs`) is derived from the same Zod
schemas the server validates with, so the document cannot drift from behaviour.

## Base and versioning

- Everything lives under **`/api/v1`**. Probes (`/health/*`) and signed file
  downloads sit outside the versioned prefix because they are infrastructure or
  links from an email, not API surface.
- A breaking change means `/api/v2`, not a new shape inside `v1`.

## Success responses

- A single resource is returned inside a named object: `{ "organization": { … } }`,
  `{ "sandbox": { … } }` — never a bare array.
- A collection is `{ "<plural>": [ … ], "nextCursor": "…" | null }`.
- `201` for a created resource, `204` for "done, nothing to say" (sign-out,
  detachment), `200` otherwise.

## Error envelope

Every failure — validation, auth, permission, not found, conflict, or an
unexpected crash — is one shape:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Invalid request",
    "details": [{ "path": "email", "message": "Invalid email" }],
    "requestId": "3f2b…"
  }
}
```

- **`code` is stable and machine-readable** (`packages/shared/src/errors.ts`). The
  UI translates by code; `message` is prose that may be reworded or translated.
- `details` appears on validation and on the few errors where a field is the
  answer ("which scope is taken").
- `requestId` is always present and equals the `x-request-id` response header. It
  is the join key between the client's screen, the server log, and a Sentry event
  (see `docs/observability.md`).
- An unexpected failure is `500 INTERNAL_ERROR` with a generic message in
  production; the real message stays in the log.
- A client mistake keeps its own status: `413 PAYLOAD_TOO_LARGE` for an oversized
  body, `400 VALIDATION_ERROR` for malformed JSON, `409 CONFLICT` with
  `Retry-After` for a transaction a concurrent writer aborted.

## Identity, tenancy, and permissions

- Authentication is the `ff_session` cookie (`HttpOnly`, `SameSite=Lax`). No
  `Authorization` header, no bearer token.
- `/api` is served from the web origin (Vite proxy in development, host rewrite in
  production) so the cookie is first-party; state-changing requests are checked
  against an `Origin` allow-list and refused with `403 CSRF_ORIGIN_REJECTED`.
- **No tenant in the payload.** A body or query containing `tenant_id`/`tenantId`
  is refused with `400 TENANT_IN_BODY`. The tenant comes from the session.
- A resource in another tenant answers **`404`**, never `403`: a `403` would
  confirm the row exists.
- Permissions are checked per route (`requirePermission('request.assign')`), and
  the catalogue is the same one the role editor writes. A caller without the grant
  gets `403 FORBIDDEN`; a caller holding a narrower one on a specific row gets the
  same `404` as a stranger.

## Lists, pagination, and filters

- Keyset pagination only: `?limit=50&cursor=<opaque>`. `nextCursor` is `null` on
  the last page. Offsets are deliberately unsupported — a queue must not skip a
  row because something was inserted while the user scrolled.
- Filters are explicit query parameters (`status`, `priority`, `unitId`,
  `q`, `from`, `to`), validated by a schema; an unknown filter is a `400`, because
  a typo that silently returns everything is how a report becomes wrong.
- `q` is Arabic-aware search (`pg_trgm` + `unaccent`), normalizing the four Arabic
  letter forms and Arabic-Indic digits.

## Idempotency and concurrency

- Queue producers pass a stable `jobId`, and the consumer claims
  `(tenant, queue, job)` inside the transaction. Enqueueing the same work twice
  runs it once.
- Mutable aggregates carry a `version`. An update sends it and a mismatch answers
  `409 STALE_VERSION`; the SQL compare-and-set is the check, not a read-then-write
  in JavaScript.
- Transitions are a table, not a pile of `if`s
  (`packages/shared/src/request-status.ts`): an illegal move is
  `409 ILLEGAL_TRANSITION`, and a reason is required on the edges that need one.

## Time, money, and locale

- Timestamps on the wire are ISO 8601 UTC; the tenant's IANA zone is for display
  and calendar-day reports only. SLA clocks are absolute elapsed durations.
- Money is a decimal string (`"1710.00"`) on the wire and `numeric(12,2)` in the
  database. Never a float, never a JSON number.
- Arabic is the default locale. Every user-facing string comes from i18next by
  code; the server's prose is never rendered to a user.

## Files

- Uploads are two-step: create the row, receive a short-lived presigned URL, upload
  the bytes, then the row moves from `pending` to `attached`. An abandoned row
  expires in 24 hours.
- Downloads are signed URLs (path + expiry + HMAC), so an `<img>` can open one
  without a session. The URL's query is never recorded in a timeline event or a
  log line.
