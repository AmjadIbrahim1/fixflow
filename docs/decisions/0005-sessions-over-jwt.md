# ADR 0005 — Server sessions in Redis instead of JWT

- **Status:** accepted (2026-11-26)
- **Deciders:** the owner (decision D2)
- **Related:** `apps/api/src/modules/auth/session-store.ts`, `session-cookie.ts`, edge cases Q84, `docs/planning/Plan.md` §0.2 R13/R14

## Context

The product needs sign-out that works, membership changes that take effect
immediately (suspend, remove, role change), and a demo where "revoke a session" is
demonstrable in one click. It also has to work behind a host rewrite without a
custom domain.

Three options: a JWT in a cookie, an opaque session id in a cookie with server
state, or a refresh/access-token pair.

## Decision

**An opaque session id in an `HttpOnly`, `SameSite=Lax` cookie, with the session
stored in Redis**, plus two supporting rules:

- **CSRF posture (R13):** the cookie stays _first-party_ because `/api` is served
  from the web origin (Vite proxy in development, host rewrite in production), and
  every state-changing request is verified against the `Origin`/`Referer`
  allow-list. A foreign origin is refused with `403 CSRF_ORIGIN_REJECTED` before
  the body is parsed.
- **Realtime (R14):** the socket does not reuse the cookie. It presents a one-time
  ticket from `POST /api/v1/realtime/ticket`, consumed with `GETDEL` while it is
  valid for 60 seconds, because a cookie-authenticated socket fails silently
  off-origin.

The session store destroys **all** sessions for a user when a membership is
suspended, removed, or an organization is deleted, and then evicts their sockets —
a socket's snapshot of permissions cannot be allowed to outlive the change.

## Consequences

- Revocation is immediate: delete a key.
- Redis is now a hard dependency of authentication; readiness reports it, and an
  outage is a `503 SESSION_STORE_UNAVAILABLE` rather than a forged-user risk.
- The cookie carries no claims, so the server resolves the caller, their
  membership, and their permissions on every request. That is one query more than
  a JWT and the correctness the product needs.
- No refresh-token table, no rotation choreography, no `jose` dependency.

## Alternatives rejected

- **JWT in a cookie.** A revoked member keeps a valid token until it expires, and
  "suspend this account now" becomes "in at most fifteen minutes" — the wrong
  answer for a security action.
- **Access + refresh pair.** Two credentials to store, rotate, and leak; the gain
  (no server lookup) is the thing this product deliberately pays for.

## Update (P13-T5)

Session ids and tickets are exactly the kind of value that must never reach a
telemetry sink, so the Sentry scrubber (`docs/observability.md`) was written to
remove cookies, headers, and query strings from every event.
