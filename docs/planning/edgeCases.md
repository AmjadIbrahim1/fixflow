# Edge Cases — FixFlow

> **Sources:** `floor_plan.md`, `understand_project_en.md`, and the 100 edge-case questions answered on November 26, 2026.
> **Purpose:** A single reference of the decisions made for edge cases, with the implementation implication of each, followed by conflicts and open parameters that must be settled before the related module is built.

**Status markers**

| Marker | Meaning |
|---|---|
| ✅ | Decision is clear and consistent with the existing plan |
| ⚠️ | Conflicts with, or changes, an earlier decision (see Section 14) |
| ❓ | Decision is clear but needs a concrete parameter/value (see Section 15) |

---

## 0. Key Takeaways

1. **Server-side sessions are effectively required.** Immediate revocation (Q1, Q8, Q20, Q28) cannot be done cleanly with stateless JWTs. This strengthens the recommendation in D2 to use Redis-backed sessions.
2. **Single organization per user is consistently applied** (Q11, Q13, Q14), but the schema should still use `organization_members`.
3. **Fail closed everywhere:** missing tenant context returns zero rows (Q27), invalid worker payloads go to dead-letter with a Sentry alert (Q26), and a `tenant_id` in a request body is rejected with 400 (Q29).
4. **SLA design is more advanced than the floor plan:** versioned policies, configurable pause behavior, catch-up after worker downtime, and a "Breached" flag.
5. **Several answers need parameter values** (timeouts, day counts, limits). They are collected in Section 15.
6. **Q35 conflicts with Q77** (a resident can own multiple units, but the unit link was a simple field). See Section 14.

---

## 1. Authentication & Sessions

| # | Edge case | Decision | Implementation implication | Status |
|---|---|---|---|---|
| 1 | Password changed while logged in on another device | Revoke all other sessions except the current one | Session store must support revoke-by-user with an exception for the current session ID | ✅ |
| 2 | Many failed login attempts | Rate limit by IP + email only, no account lock | Redis-backed `express-rate-limit` with a composite key; no lock state on the user row | ✅ |
| 3 | Login with an unverified email | Block completely and automatically resend the verification email | Return a specific error code; throttle the automatic resend to avoid email abuse | ✅ |
| 4 | Password-reset link lifetime | 15 minutes, single use | Store a hashed token with `expires_at` and `used_at`; invalidate on use | ✅ |
| 5 | Reset requested for a non-existent email | Always return the same response | No account enumeration; keep response time similar for both cases | ✅ |
| 6 | Session expires while filling a long form | Save the draft locally and restore it after login | Persist drafts per form key client-side; restore after re-authentication and redirect back | ✅ |
| 7 | Changing email | Verify both the old and the new email | Two-step confirmation flow; the change applies only after both confirmations | ✅ |
| 8 | User deactivated while session and socket are active | Cut immediately | On deactivation, delete sessions and force-disconnect the user's sockets | ✅ |

---

## 2. Organizations, Membership & Registration

| # | Edge case | Decision | Implementation implication | Status |
|---|---|---|---|---|
| 9 | How an open-registration resident is linked to an org | Search by organization name + manager approval | Need a public, minimal org-search endpoint and a join-request flow; limit what the search exposes | ✅ |
| 10 | Resident awaiting approval | Pending screen only | No request creation until approved; define auto-expiry of stale pending users (see Section 15) | ❓ |
| 11 | Email already registered in another org | Reject with a clear message | Consistent with Q18 (single org); the schema still keeps `organization_members` | ✅ |
| 12 | Invitation lifetime | 7 days | `expires_at` on invitations; resend invalidates the previous token | ✅ |
| 13 | Invite sent to an email that already has an account in another org | Reject | Check at invitation time, not only at acceptance time | ✅ |
| 14 | Last Org Admin tries to remove themselves or their role | Not allowed | Enforce "at least one Org Admin per org" in the service layer and add a test | ✅ |
| 15 | Member removed from the org: their work | Stays linked to them (historical) | Keep foreign keys and display the former member as "former member"; do not hard-delete the user row | ✅ |
| 16 | Changing the org slug | Allowed, with redirect from the old slug | Need a `slug_history` table or similar; keep old slugs reserved | ✅ |
| 17 | Deleting an organization | Soft delete with a 30-day grace period | Scheduled purge job after grace; block logins and API access during grace; define the purge scope across R2 files | ✅ |

---

## 3. Roles & Permissions

| # | Edge case | Decision | Implementation implication | Status |
|---|---|---|---|---|
| 18 | Deleting a role that members use | Soft-disable the role | Disabled roles grant nothing but remain for history; show a warning in the roles UI | ✅ |
| 19 | Member with conflicting roles | Explicit deny wins over allow | Permission model needs an explicit `deny` effect, not only `allow`; unit-test the evaluation order | ✅ |
| 20 | Role permissions edited while users are online | Applies immediately on the next request | No long-lived permission cache; if cached, invalidate on role change | ✅ |
| 21 | Custom role granting more than its creator holds | Not allowed: you can only grant what you hold | Validate on role create/update against the actor's effective permissions | ✅ |
| 22 | Built-in system roles | Clone only | System roles are read-only; the UI offers "Duplicate" to create an editable custom role | ✅ |
| 23 | Technician opens an unassigned work order by direct URL | Return 404 | Resource-level check that does not reveal existence | ✅ |
| 24 | What a Vendor can see | Assigned work orders, request details, and property info, but never internal notes | Strip internal comments from every vendor-facing query and event ⚠️ consider hiding resident contact details (see Section 14) | ⚠️ |

---

## 4. Tenancy & RLS

| # | Edge case | Decision | Implementation implication | Status |
|---|---|---|---|---|
| 25 | How Platform Admin accesses tenant data | Logged impersonation | Every impersonation session is recorded (who, which tenant, when, why); the audit log is deferred (Q75), so this needs at least minimal logging now | ⚠️ |
| 26 | Worker job with missing or wrong `tenant_id` | Dead-letter + Sentry alert | Validate the payload before any DB access; never process with a guessed tenant | ✅ |
| 27 | Query executed without tenant context | Fail closed: zero rows | RLS policy uses `NULLIF(current_setting(...), '')`; add a test | ✅ |
| 28 | Member removed while connected to Socket.IO | Leave the rooms immediately | Emit a server-side "member removed" event that forces room leave | ✅ |
| 29 | Request body contains `tenant_id` | Reject with 400 | Zod schemas reject unknown tenant keys; tenant always comes from the verified session | ✅ |
| 30 | Redis cache keys | Always prefixed with the tenant | Central cache-key helper that requires a tenant argument | ✅ |

---

## 5. Properties, Units & Assets

| # | Edge case | Decision | Implementation implication | Status |
|---|---|---|---|---|
| 31 | Deleting a property that has open requests | Soft delete; the requests remain | Requests keep referencing the deleted property; UI marks it as deleted | ✅ |
| 32 | Moving a unit to another building | Allowed; history stays | Store the building at request time if reports must reflect the old location (see Section 15) | ❓ |
| 33 | Request on a unit with no resident | Managers and employees can open it | Permission `request.create_on_behalf`; record who created it and for which unit | ✅ |
| 34 | Resident moves out of a unit | Manager updates the field; old requests stay on the unit | Requests belong to the unit, not the person | ✅ |
| 35 | Resident owning multiple units | Multiple units supported | Needs a `unit_members` table rather than a single field ⚠️ | ⚠️ |
| 36 | `properties.code` uniqueness with soft delete | Partial unique index (`WHERE deleted_at IS NULL`) | Same pattern for every unique constraint on soft-deleted tables | ✅ |
| 37 | Asset retired while it has open requests | Allowed; stays for history | Retired assets are hidden from new-request pickers but visible on old ones | ✅ |

---

## 6. Requests & Categories

| # | Edge case | Decision | Implementation implication | Status |
|---|---|---|---|---|
| 38 | Duplicate requests from neighbors | Link as "related" | Many-to-many `related_requests`; no merging, so each requester keeps their own thread | ✅ |
| 39 | A resident submits many requests quickly | Rate limit | Per-user limit on the create-request endpoint | ✅ |
| 40 | Emergency and the resident does not know the category | Shortened emergency flow | Minimal form (location + description + photo); category set later by staff; priority behavior ❓ | ❓ |
| 41 | Editing a request after submission | Allowed at any time, with history | Every edit creates an activity event with before/after values; clarify behavior after Closed ❓ | ❓ |
| 42 | Cancelling a request with an in-progress work order | Manager only | Cancellation needs a reason (from the predefined list, Q24) and handles the child work orders explicitly ❓ | ❓ |
| 43 | Reopening a Closed request | Allowed within 7 days | Store `closed_at`; after 7 days the requester must create a new request | ✅ |
| 44 | Deleting a category used by requests | Soft-disable | Disabled categories cannot be chosen for new requests; the subtree is handled as well | ✅ |
| 45 | Category or priority changed after the SLA started | SLA stays on the original values | The `sla_instance` is not recalculated; the change is logged in the timeline | ✅ |
| 46 | Resident does not confirm resolution | Reminder, then auto-close | Scheduled job; the number of days is ❓ | ❓ |

---

## 7. Work Orders & Assignment

| # | Edge case | Decision | Implementation implication | Status |
|---|---|---|---|---|
| 47 | Request status with multiple work orders | Derived automatically | Computed from child work-order statuses; define the aggregation table ❓ | ❓ |
| 48 | Technician does not respond to an assignment | Reminder, then reassign | Delayed BullMQ job; timeout values ❓ | ❓ |
| 49 | Two managers assign at the same time | Optimistic locking | `version` column; the loser receives a 409 and must refresh | ✅ |
| 50 | Technician unavailable (leave) | `availability` field | Used by manual-assignment warnings and by auto-assign | ✅ |
| 51 | Auto-assign finds no eligible technician | Stays unassigned + alert | Notify managers; show in an "Unassigned" queue | ✅ |
| 52 | Maximum open work orders per technician | Configurable per org | Org setting; auto-assign respects it | ✅ |
| 53 | Team member removed or absent | Alert the team lead | Implies a "Lead" role inside a team (see D7); no automatic redistribution | ❓ |
| 54 | Illegal status transition (Resolved → In Progress) | Manager only (reopen) | Transition table in the domain layer; record the reason | ✅ |
| 55 | Work order with no updates for a long time | Stale reminder to the technician | Scheduled job; threshold ❓ | ❓ |

---

## 8. SLA & Escalation

| # | Edge case | Decision | Implementation implication | Status |
|---|---|---|---|---|
| 56 | SLA clock during On Hold / Waiting for Parts | Configurable per policy | Policy field such as `pause_on_hold` (and per target if needed) | ✅ |
| 57 | Worker down or late when an SLA deadline passes | Catch-up on recovery + delay notification | Idempotent breach processing; record the real detection time vs deadline | ✅ |
| 58 | SLA policy changed with open instances | Versioned policy | `sla_policies` are versioned; each instance points to the version it started with | ✅ |
| 59 | What satisfies the Response SLA | First move to In Progress | Assignment alone does not stop the response clock | ✅ |
| 60 | Escalation when the priority is already Critical | Notification + "Breached" flag | Flag stored on the SLA instance and displayed in lists | ✅ |
| 61 | Repeated escalation notifications | Once, plus once more on breach | Dedupe by (instance, level) | ✅ |
| 62 | Time zones and DST (Egypt) | Calendar-based, using the org's timezone | Store UTC; compute deadlines using the org timezone; DST tests are mandatory ⚠️ | ⚠️ |
| 63 | Priority changed manually after an automatic escalation | Logged in the timeline only | No reset of escalation state; the SLA is unchanged (consistent with Q45) | ✅ |
| 64 | Requester reopens after Resolved | Counted as a separate reopen | Reopen count tracked; SLA handling for reopens needs a parameter ❓ | ❓ |

---

## 9. Attachments

| # | Edge case | Decision | Implementation implication | Status |
|---|---|---|---|---|
| 65 | Image limits | 5 MB × 5 images | Enforce on the client and on the presigned upload; reject on the server | ✅ |
| 66 | HEIC images from iPhone | Convert to JPEG | Server-side conversion in the worker; adds an image-processing dependency | ✅ |
| 67 | Uploaded files with no request created (orphans) | Periodic cleanup job | Mark uploads `pending` and delete them if not attached within a TTL ❓ | ❓ |
| 68 | Non-image file with an image extension | Magic-bytes check | Validate the real content type on the server, not the extension or the declared MIME | ✅ |
| 69 | EXIF / GPS data | Strip | Part of the conversion/processing step | ✅ |
| 70 | Deleting an attachment | Soft delete | Metadata remains; the physical R2 object follows a retention rule ❓ | ❓ |
| 71 | Shared presigned URL | Valid for 5 minutes | Generate on demand after an authorization check | ✅ |

---

## 10. Notifications, Email & Realtime

| # | Edge case | Decision | Implementation implication | Status |
|---|---|---|---|---|
| 72 | Email bounce | Mark the email address invalid | Flag on the user; stop sending and surface it to admins | ✅ |
| 73 | Notification preferences | Per event type | `notification_preferences` by (user, event type, channel) | ✅ |
| 74 | Email language | User preference | `locale` stored on the user; default Arabic (Q40) | ✅ |
| 75 | Duplicate emails from job retries | Idempotency key | Deterministic key per (event, recipient) | ✅ |
| 76 | Many rapid changes on one request | Batch emails, immediate in-app | Debounce window for email; in-app notifications are not delayed | ✅ |
| 77 | Socket reconnect after missed events | Refetch + "new updates" badge | TanStack Query invalidation on reconnect; no event replay | ✅ |
| 78 | Internal notes in notifications to residents | Never, even in realtime events | Separate event payloads by audience; verify with tests | ✅ |
| 79 | Redis outage | Depends on the endpoint | Need an endpoint-by-endpoint degradation table ❓ | ❓ |

---

## 11. Search, i18n & RTL

| # | Edge case | Decision | Implementation implication | Status |
|---|---|---|---|---|
| 80 | Arabic search | Trigram + normalization | Normalize alef forms, ya/alef maqsura, ta marbuta/ha, diacritics, and Arabic-Indic digits; `pg_trgm` + `unaccent` | ✅ |
| 81 | Multi-language content | System terms in i18n; user data in its own language | Category names and statuses via translation keys; user-entered text stays as written | ✅ |
| 82 | Mixed Arabic/English/number text | `dir="auto"` / `<bdi>` + RTL tests | Component tests for RTL/LTR rendering | ✅ |
| 83 | Digit style | Western digits in data/tables; Arabic-Indic in prose | Per-context formatting helper | ✅ |
| 84 | Calendar | Gregorian + optional Hijri | Gregorian is storage and default; Hijri display is a user setting | ✅ |
| 85 | Switching language mid-form or route | Preserve state and route | No reload; form values must survive the switch | ✅ |

---

## 12. Preventive Maintenance, Vendors & Billing

| # | Edge case | Decision | Implementation implication | Status |
|---|---|---|---|---|
| 86 | Preventive job missed multiple cycles | Generate only the last cycle | Avoids a flood of work orders after downtime | ✅ |
| 87 | Previous preventive work order still open | Alert the manager | Do not auto-skip and do not silently create a duplicate | ✅ |
| 88 | Recurrence type | Both: fixed interval and from completion | Schedule has a `mode` field | ✅ |
| 89 | Vendor quote approval | Manager approves | Permission `quote.approve`; status flow Draft → Submitted → Approved/Rejected | ✅ |
| 90 | Vendor invoice | Must be linked to a work order | `work_order_id` is required on vendor invoices | ✅ |
| 91 | Currency and rounding | EGP only, `numeric(12,2)` | Resolves D4(b); add `currency` column defaulted to `EGP` for forward compatibility | ✅ |
| 92 | Duplicate or late Stripe webhooks | Idempotency by event id + a processed-events table | Verify signatures; ignore already-processed events | ✅ |
| 93 | Payment failure or refund | Explicit state machine + timeline | Document the invoice/payment states and allowed transitions | ✅ |

---

## 13. Dashboard, Reports, Deletion & Demo

| # | Edge case | Decision | Implementation implication | Status |
|---|---|---|---|---|
| 94 | Dashboard caching | TTL + invalidation on change | Tenant-scoped keys (Q30); invalidate on relevant writes | ✅ |
| 95 | Very large CSV export | Background job + emailed link, with a reasonable limit | The limit value is ❓; the link must be short-lived and authorized | ❓ |
| 96 | CSV injection (`=`, `+`, `@`, `-`) | Escape at export time only | Prefix risky cells on export; stored data is unchanged | ✅ |
| 97 | Arabic PDF export | HTML → PDF (Puppeteer) | Correct Arabic shaping and RTL; check memory limits on Render | ✅ |
| 98 | Restoring soft-deleted records | Restore only if no unique-constraint conflict | Restore endpoint checks partial-unique conflicts and returns a clear error | ✅ |
| 99 | Periodic demo reset | Read-only demo + sandbox | Design of the sandbox is ❓ ⚠️ | ⚠️ |
| 100 | Demo abuse | Rate limits + emails disabled + per-tenant quotas + Sentry monitoring | Demo mode config flag that disables outbound email and enforces quotas | ✅ |

---

## 14. Conflicts and Required Follow-ups

1. **Q35 vs Q77 (D8):** A resident can own multiple units, so a simple field is insufficient. **Action:** adopt a `unit_members` table (the floor plan already includes it) and update D8.
2. **Q62 vs Q32 (24/7 SLA):** "Calendar-based" computation conflicts with a pure 24/7 absolute-duration model. **Action:** decide whether a 24-hour target means 24 elapsed hours (DST-safe) or "same wall-clock time next day". Absolute durations are simpler and DST-safe.
3. **Q25 vs Q75 (audit log deferred):** Impersonation must be recorded. **Action:** add a minimal append-only impersonation log now, even though the full audit log is later.
4. **Q24-D (Vendor sees property info):** Property info may include resident names or contact details. **Action:** define exactly which fields vendors can see.
5. **Q99-D vs Q99 (multi-org seed + periodic reset):** A read-only demo conflicts with the Playwright journey and recruiter experience. **Action:** design the sandbox mode: a writable, isolated, auto-expiring tenant per visitor, or a shared demo with scheduled reset.
6. **Q1, Q8, Q20, Q28 vs D2:** Immediate revocation requires server-side sessions. **Action:** settle D2 in favor of Redis sessions, and remove the JWT/refresh-token parts of the design if sessions are chosen.
7. **Q53 and D7:** The "team lead" concept implies team roles. **Action:** decide between a `teams` table and per-assignment roles (Lead / Helper).
8. **Q66:** HEIC conversion adds an image-processing dependency in the worker. **Action:** choose the library and verify it works on Render.
9. **Q91 vs Q78:** Resolves the "no currency" contradiction: **EGP only**. Billing placement (D4a) and gateway (D4c) are still open.

---

## 15. Open Parameters (values still needed)

| Related Q | Parameter | Suggested starting point |
|---|---|---|
| 10 | Auto-expiry for pending residents | 14 days |
| 32 | Whether reports show the building at request time or current building | Current building, with the history kept |
| 40 | Priority applied to emergency-flow requests | Critical, adjustable by the manager |
| 41 | Whether a Closed request can still be edited | No; edits stop at Resolved |
| 42 | How child work orders are handled on cancellation | Cancel all non-completed ones |
| 46 | Days before auto-close after resolution | 7 days (after a reminder at day 3) |
| 47 | Aggregation of work-order statuses into the request status | Define a table (e.g., all done → Resolved) |
| 48 | Technician response timeout before reassign | Based on priority (e.g., 30 minutes for Critical) |
| 55 | Stale threshold for no-update work orders | 24 hours for In Progress |
| 64 | SLA behavior on reopen | New resolution clock, same response result |
| 67 | TTL for pending uploads | 24 hours |
| 70 | Retention of the R2 object after soft delete | 30 days, then purge |
| 79 | Redis-outage behavior per endpoint | Reads work; writes that need queues use an outbox |
| 95 | Row limit for CSV export | 100,000 rows |
| 99 | Sandbox design | Per-visitor temporary tenant with auto-expiry |

---

## 16. Test Checklist Derived from These Decisions

- **Auth:** session revocation on password change (Q1), deactivation (Q8), and role change (Q20); reset-link single use (Q4); no enumeration (Q5).
- **Tenancy:** zero rows without context (Q27); body `tenant_id` rejected (Q29); worker dead-letter on a bad payload (Q26); cache key prefixing (Q30).
- **Permissions:** explicit deny wins (Q19); no privilege escalation through custom roles (Q21); 404 on unassigned work orders (Q23); vendors never see internal notes (Q24, Q78).
- **Workflow:** optimistic-locking conflicts (Q49); illegal transitions (Q54); the last Org Admin guard (Q14); reopen window (Q43).
- **SLA:** pause/resume per policy (Q56); catch-up after worker downtime (Q57); policy versioning (Q58); DST boundaries (Q62); no duplicate escalations (Q61).
- **Files:** magic-bytes validation (Q68); HEIC conversion and EXIF stripping (Q66, Q69); presigned URL expiry (Q71).
- **i18n/RTL:** mixed-direction text (Q82); digit formatting (Q83); language switch preserving form state (Q85); Arabic search normalization (Q80).
- **Money/Exports:** webhook idempotency (Q92); CSV injection escaping (Q96); Arabic PDF rendering (Q97).
- **Demo:** quotas and disabled email (Q100); sandbox isolation (Q99).
