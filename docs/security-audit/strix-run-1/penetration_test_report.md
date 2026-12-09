# Security Penetration Test Report

**Generated:** 2026-12-07 07:49:55 UTC

# Executive Summary

An authorized gray-box and white-box assessment of the **FixFlow** multi-tenant maintenance SaaS was performed against the owner's local stack (API on port 4000, web client on port 5173) and the corresponding source tree. Coverage included all 133 API operations, ten seeded demo accounts across two tenants, live cross-tenant probing, role-matrix testing, session and token handling, injection, uploads, realtime, and business logic.

**Overall risk posture: Moderate.** The core security model is strong and was verified rather than assumed. Tenant isolation held on every live test: a session can only act inside the tenant resolved from its own membership, PostgreSQL row-level security is enforced with a non-bypass role, and all 90+ cross-tenant object-substitution probes returned 404/403. Object-property binding is strict, invoice arithmetic is server-side, uploads and signed links are contained, and no SQL injection or stored cross-site scripting was found. The issues that remain sit at the edges of that model: a membership state transition, rate-limit keying, and the economics of the public demo sandbox.

**Key findings (5 confirmed, all with working reproductions):**
- **Privilege restoration (Medium).** A member delegated only `member.manage` can reactivate a suspended administrator, restoring permissions the same caller is explicitly refused when appointing through approval, invitation or role replacement.
- **Rate-limit bypass (Medium).** Login, registration and password-reset throttles are keyed on a client-supplied `X-Forwarded-For` value, so rotating the header removes the only anti-automation control and enables unlimited password guessing.
- **Demo sandbox abuse (Medium, two findings).** The anonymous sandbox-creation budget is defeated the same way, and the 25-request demo allowance is enforced with a non-atomic count-then-insert that parallel requests overshoot.
- **Realtime session revocation (Low).** An established Socket.IO connection keeps its tenant rooms after logout and continues to receive events.

**Business impact:** the privilege-restoration issue converts a deliberately limited roster-management delegation into durable tenant-administrator access, exposing and allowing modification of tenant data. The rate-limit bypass makes credential stuffing against any account feasible and enables mail flooding of third parties. The sandbox issues let an anonymous visitor consume unbounded demo resources.

**Remediation theme:** the authorization decisions themselves are correct; what needs hardening is the small set of places where an invariant is enforced on one path but not its siblings (reactivate versus approve), where a security key is derived from caller-controlled input (trusted proxy header), and where a limit is not atomic (quota counters). All five fixes are small and localized.

# Methodology

The assessment followed **OWASP WSTG** with PTES-style scoping, combining **white-box source review** and **live dynamic validation** against the owner's local development stack. Testing was performed only against the API (port 4000, base path `/api/v1`) and the web client (port 5173); no other host was contacted.

**Scope**
- Source tree of the monorepo (API, web, worker, database schema and migrations, shared packages).
- Live API and web application, using the documented demo seed accounts for two tenants and for every role (administrator, manager, technician, employee, resident, vendor, and an unverified account), plus purpose-created disposable tenants and accounts for state-changing tests.

**Activities**
- Surface mapping: OpenAPI enumeration of all 133 operations, authenticated and anonymous route probing, role-to-endpoint status matrix across ten accounts, and a static route-to-guard-to-service map with a row-level-security audit.
- Object-level authorization: 90+ cross-tenant probes in both directions covering properties, buildings, units, assets, categories, attachments, requests, comments, activity, work orders, tasks, vendors, quotes, invoices, payments, preventive schedules, SLA policies, notifications, members, roles and exports; plus same-tenant, other-member probes and foreign-id body references.
- Function-level authorization: 63 mutating endpoints called by low-privilege roles, role-grant delegation bounds, invitation and approval flows, suspension and re-admission, tenant switching, and HTTP verb tampering.
- Object-property authorization and data exposure: baseline-plus-one-field mass-assignment sweep across 14 create/update endpoints, and response-field enumeration for every module and role.
- Session and authentication: cookie forgery and tampering, fixation, logout revocation, session rotation, throttling behaviour, and token handling for reset, verification, email change and invitations.
- Injection and content handling: SQL injection through search, filters, sort and cursor parameters (manual differential matrix plus sqlmap), stored and reflected cross-site scripting exercised in a real browser, server-side request forgery, file upload validation, path traversal, and signed-link tampering.
- Business logic: demo sandbox provisioning and quota, invoice totals and payment integrity including concurrency, SLA dedupe, preventive generation, plan limits, and the last-administrator invariant under race conditions.
- Realtime: ticket issuance, replay, expiry and binding, room authorization, cross-tenant event delivery, and connection revocation.

**Constraints honestly recorded**
- The local deployment uses a demo mode with no readable mail sink, so flows that require an emailed token (invitation acceptance, password reset, email verification and email change) could only be tested for invalid-token handling, not for replay or expiry with a genuine token.
- Direct database and cache access was deliberately not used, because only the two HTTP targets were authorized.
- Resource-exhaustion scenarios (filling the shared demo disk through uploads) were not driven to completion, to keep the stack usable.
- Static analysis tooling was partially limited by the size of the mounted tree; the manual route, guard and row-level-security audit completed and was cross-checked against live behaviour.

# Technical Analysis

**Severity model:** ratings reflect demonstrated exploitability and business consequence, not scanner labels. Four findings are Medium and one is Low. No Critical or High finding was confirmed; the conditions that would raise any of them are stated in each finding.

**Confirmed findings**

1. **Privilege escalation through membership reactivation (Medium).** Approval, invitation creation and role replacement all pass the caller's effective permission set through an "appointing is a grant" check, refusing any role that carries a permission the caller does not hold. The reactivation path skips that check entirely: it verifies only that the suspended membership still has role rows, then sets the membership active. A caller holding only `member.manage` can therefore restore a suspended administrator. Reproduction showed the same caller refused when appointing that role through approval, but successful through reactivation, after which the restored account could change tenant settings and read invoices and the member roster while the reactivating account remained forbidden. Root cause is a missing call to the shared grant-authority helper on one sibling path.

2. **Rate-limit bypass through a trusted proxy header (Medium).** The login, registration and password-reset limiters build their key as `address|email`, and the address is taken from the request's client IP. Because the deployment runs with a non-zero proxy-hop count while no sanitising proxy sits in front of the API, Express derives that address from the caller-supplied `X-Forwarded-For` header. With no header or a constant header the eleventh login attempt is refused with 429; with the header rotated per request, every attempt returns 401. The same pattern was reproduced on password reset and registration. The limiter itself is correct; the key is attacker-chosen.

3. **Anonymous demo-sandbox budget bypass (Medium).** The public sandbox endpoint's only anti-automation control is a per-address budget of three per hour, keyed on the same spoofable address. A baseline call returned 429 and two immediately following calls carrying a fabricated forwarding header created two new tenants. This shares a root cause with finding 2 but is a distinct endpoint and control, with the impact of unbounded anonymous tenant provisioning.

4. **Demo request allowance race (Medium).** The 25-request sandbox allowance is enforced by counting the tenant's rows and then inserting, in the same transaction but with no lock. Five barrier-synchronised creates from a workspace holding 24 rows all returned 201, leaving 29 rows; a later sequential create was correctly refused with the quota error. The allowance is defeated reliably but the overshoot is bounded by the per-member creation limiter.

5. **Realtime connection survives logout (Low).** Logout destroys the Redis session, but the realtime layer is never told to evict that user; the socket's session liveness is checked only at handshake. A socket connected before logout continued to accept subscriptions and received an event created after logout, while the same session was refused on every HTTP route. Password reset, suspension, removal and role changes do evict, so logout is the single path that omits it.

**Systemic themes**
- **Authorization is strong on resources, weaker on state transitions.** Every object-level read/write path is guarded by membership resolution plus row-level security, and delegated role appointment is bounded. The one escalation found is a membership lifecycle transition that bypasses a rule its siblings enforce.
- **Security keys derived from caller-controlled input.** Two findings share one root cause: a trusted-proxy configuration combined with limiters keyed on the client address. One fix addresses both.
- **Non-atomic enforcement of limits.** The demo allowance assumes transaction atomicity that a count-then-insert does not provide; the same pattern should be checked wherever a quota is enforced by counting.
- **Revocation coverage is per-path, not centralized.** Session destruction and realtime eviction are invoked separately by each path, so a newly added path can silently omit one.

**Areas verified clean with named controls**
- Cross-tenant object access, in both directions, across every resource family: blocked by membership-scoped tenant resolution, explicit tenant predicates, and enforced row-level security (a query without an explicit tenant predicate still returned only the caller's rows).
- Mass assignment: all request schemas are strict, tenant identifiers in bodies are rejected globally, invoice totals are recomputed server-side, and payment over/negative/double-spend attempts all failed.
- Session forgery, fixation, logout replay, suspension and demotion: all rejected.
- SQL injection: no raw SQL or dynamic identifiers; bound parameters at every sink; differential and sqlmap testing negative.
- Stored and reflected cross-site scripting: payloads stored through requests, comments, vendor fields and invoice lines rendered escaped in a real browser.
- SSRF: no outbound-fetch sink exists.
- Upload traversal, content-type confusion, signed-link tampering and export path traversal: all refused.
- Last-administrator race: 11 attempts, never two successful demotions.

**Attack-chaining assessment.** The confirmed findings were examined for composability. The rate-limit bypass could in principle enable guessing a delegated manager's password, which is the precondition for the privilege-restoration finding; that is a chain of preconditions rather than a demonstrated end-to-end path and was not treated as raising either rating. The two demo findings compound into greater demo resource consumption but cross no tenant boundary. No chain crosses a trust boundary that the individual findings do not, so no additional chained report was filed.

**Unverified, carried as follow-up**
- Invitation acceptance by a previously suspended member: the code re-activates the membership and adds the invited role without removing retained roles, which would reproduce the same grant bypass through a second path. The precondition was confirmed over HTTP, but the final step needs the emailed invitation token, which this demo deployment never delivers.
- Password-reset, email-verification and email-change token replay and expiry: same email-token blocker.
- Demo sandbox expiry: enforced only by the worker's purge sweep, not observable over HTTP.
- Account-level suspension: the per-request session check does not consult the user record, but no HTTP route sets that column, so the path is only reachable by operator action.
- Upload count and storage caps: documented but not enforced; not driven to exhaustion to keep the shared demo environment usable.

**Configuration observations (not vulnerabilities)**
- With demo mode enabled, the 25-request demo allowance is passed to every tenant, including the seeded ones, silently capping their lifetime request creation.
- A soft-deleted property remains readable and editable by a manager who already holds the permission in that tenant; it is an intra-tenant state-machine inconsistency with no cross-tenant or cross-user effect.
- Signed storage links and session cookies are signed with the same server secret; separation would limit the blast radius of a secret disclosure.

# Recommendations

**Immediate**
1. Enforce the grant-authority rule on membership reactivation: before reactivating a suspended membership, load the roles it still holds and refuse with the same "permission not held" error used by approval, invitation and role replacement when any of those roles carries a permission the caller lacks. Apply the same rule at invitation acceptance, and clear retained role rows when a suspended or removed member is re-admitted through a new invitation.
2. Stop deriving security-relevant addresses from caller-controlled headers. Key every limiter (login, registration, password reset, demo sandbox) on the transport peer address, or require a fronting proxy that overwrites `X-Forwarded-For` and set the trusted hop count to match the real number of proxies. Add a regression test that rotates the header and asserts the eleventh attempt is still refused.
3. Make quota enforcement atomic: check and increment a per-tenant counter in one statement, lock the tenant row around the count and insert, or enforce the ceiling with a database constraint, so parallel requests at the boundary cannot overshoot.
4. Evict realtime connections on logout, and re-check session liveness on subscription or heartbeat so silent session expiry is covered as well.

**Short-term**
5. Centralize session teardown so every path that destroys a session — logout, reset, suspension, removal, role change, organization deletion — routes through one helper that also evicts realtime connections.
6. Review every other authorization check that is duplicated across sibling paths and make the shared decision a single helper; the escalation found was caused by one path omitting a check its siblings perform.
7. Decide and enforce the documented upload limits (file size and count per request) and add a rate limit to upload slot reservation.

**Medium-term**
8. Separate the storage-signing secret from the session-signing secret so one disclosure cannot both mint sessions and mint cross-tenant export links.
9. Gate the demo request allowance on a tenant setting so production and seeded tenants are not capped by demo configuration.
10. Add the soft-delete condition to the property and unit update predicates so restore remains the only un-deletion path.

**Retest and validation**
- Re-run the reactivation escalation with a delegated `member.manage`-only role: appointment of an administrator must still fail, and reactivation of a suspended administrator must now also fail with the permission-not-held error, while an administrator must still be able to reactivate.
- Re-run the throttle tests with a rotated `X-Forwarded-For`: the eleventh login and sixth reset request must be refused regardless of the header, and demo sandbox creation must hit its budget.
- Re-run the parallel request-creation burst at the quota boundary: no more than the allowed number of rows may commit.
- Re-run the socket logout test: a connection established before logout must stop receiving events immediately.
- When a mail sink is available, complete the deferred token tests: invitation acceptance by a suspended member, single-use and expiry for reset/verification/email-change tokens, and invitation token replay and expiry.

