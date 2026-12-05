# Edge Cases — FixFlow

> **Sources:** `floor_plan.md`, `understand_project_en.md`, the 100 original edge-case questions answered on November 26, 2026, and the 16 billing integrity safeguards added December 4, 2026 (Section 17).
> **Purpose:** A single reference of the decisions made for edge cases, with the implementation implication of each, followed by conflicts and open parameters that must be settled before the related module is built.

> **Reading the numbers (updated 2026-12-05):**
> The 100 rulings in this file are **E-1 … E-100**; every table labels its first column `E #`.
> The 100 recorded answers live in `understand project.en.md` and are **U-1 … U-100**. A bare
> `Qn` means *this file's* ruling (`E-n`); the same number in the answers file is a different
> item, so cross-document references carry the prefix (the one such reference below is `U-18`).
>
> **Section 15 is no longer open:** every parameter was adopted and is binding in `Plan.md`
> §0.3. **Section 17 keeps its status marks as a historical record**; implementation status is
> maintained in `project.md`.


**Status markers**

| Marker | Meaning |
|---|---|
| ✅ | Decision is clear and consistent with the existing plan |
| ⚠️ | Conflicts with, or changes, an earlier decision (see Section 14); in Section 17 it marks a partial implementation with a verification gap |
| ❓ | Decision is clear but needs a concrete parameter/value (see Section 15) |
| 📝 | Requirement is specified and binding but not implemented yet |

---

## 0. Key Takeaways

1. **Server-side sessions are effectively required.** Immediate revocation (Q1, Q8, Q20, Q28) cannot be done cleanly with stateless JWTs. This strengthens the recommendation in D2 to use Redis-backed sessions.
2. **Single organization per user is consistently applied** (Q11, Q13, Q14), but the schema should still use `organization_members`.
3. **Fail closed everywhere:** missing tenant context returns zero rows (Q27), invalid worker payloads go to dead-letter with a Sentry alert (Q26), and a `tenant_id` in a request body is rejected with 400 (Q29).
4. **SLA design is more advanced than the floor plan:** versioned policies, configurable pause behavior, catch-up after worker downtime, and a "Breached" flag.
5. **Several answers need parameter values** (timeouts, day counts, limits). They are collected in Section 15.
6. **Q35 conflicts with Q77** (a resident can own multiple units, but the unit link was a simple field). See Section 14.
7. **Billing integrity is specified separately in Section 17.** Overpayment, concurrency, auditability, invoice immutability, the issued PDF snapshot, issuance recovery, refunds, and provider-webhook idempotency are covered by Q101–Q116; entries marked 📝 are not built yet.

---

## 1. Authentication & Sessions

| E # | Edge case | Decision | Implementation implication | Status |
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

| E # | Edge case | Decision | Implementation implication | Status |
|---|---|---|---|---|
| 9 | How an open-registration resident is linked to an org | Search by organization name + manager approval | Need a public, minimal org-search endpoint and a join-request flow; limit what the search exposes | ✅ |
| 10 | Resident awaiting approval | Pending screen only | No request creation until approved; define auto-expiry of stale pending users (see Section 15) | ❓ |
| 11 | Email already registered in another org | Reject with a clear message | Consistent with U-18 (single org); the schema still keeps `organization_members` | ✅ |
| 12 | Invitation lifetime | 7 days | `expires_at` on invitations; resend invalidates the previous token | ✅ |
| 13 | Invite sent to an email that already has an account in another org | Reject | Check at invitation time, not only at acceptance time | ✅ |
| 14 | Last Org Admin tries to remove themselves or their role | Not allowed | Enforce "at least one Org Admin per org" in the service layer and add a test | ✅ |
| 15 | Member removed from the org: their work | Stays linked to them (historical) | Keep foreign keys and display the former member as "former member"; do not hard-delete the user row | ✅ |
| 16 | Changing the org slug | Allowed, with redirect from the old slug | Need a `slug_history` table or similar; keep old slugs reserved | ✅ |
| 17 | Deleting an organization | Soft delete with a 30-day grace period | Scheduled purge job after grace; block logins and API access during grace; define the purge scope across R2 files | ✅ |

---

## 3. Roles & Permissions

| E # | Edge case | Decision | Implementation implication | Status |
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

| E # | Edge case | Decision | Implementation implication | Status |
|---|---|---|---|---|
| 25 | How Platform Admin accesses tenant data | Logged impersonation | Every impersonation session is recorded (who, which tenant, when, why); the audit log is deferred (Q75), so this needs at least minimal logging now | ⚠️ |
| 26 | Worker job with missing or wrong `tenant_id` | Dead-letter + Sentry alert | Validate the payload before any DB access; never process with a guessed tenant | ✅ |
| 27 | Query executed without tenant context | Fail closed: zero rows | RLS policy uses `NULLIF(current_setting(...), '')`; add a test | ✅ |
| 28 | Member removed while connected to Socket.IO | Leave the rooms immediately | Emit a server-side "member removed" event that forces room leave | ✅ |
| 29 | Request body contains `tenant_id` | Reject with 400 | Zod schemas reject unknown tenant keys; tenant always comes from the verified session | ✅ |
| 30 | Redis cache keys | Always prefixed with the tenant | Central cache-key helper that requires a tenant argument | ✅ |

---

## 5. Properties, Units & Assets

| E # | Edge case | Decision | Implementation implication | Status |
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

| E # | Edge case | Decision | Implementation implication | Status |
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

| E # | Edge case | Decision | Implementation implication | Status |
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

| E # | Edge case | Decision | Implementation implication | Status |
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

| E # | Edge case | Decision | Implementation implication | Status |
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

| E # | Edge case | Decision | Implementation implication | Status |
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

| E # | Edge case | Decision | Implementation implication | Status |
|---|---|---|---|---|
| 80 | Arabic search | Trigram + normalization | Normalize alef forms, ya/alef maqsura, ta marbuta/ha, diacritics, and Arabic-Indic digits; `pg_trgm` + `unaccent` | ✅ |
| 81 | Multi-language content | System terms in i18n; user data in its own language | Category names and statuses via translation keys; user-entered text stays as written | ✅ |
| 82 | Mixed Arabic/English/number text | `dir="auto"` / `<bdi>` + RTL tests | Component tests for RTL/LTR rendering | ✅ |
| 83 | Digit style | Western digits in data/tables; Arabic-Indic in prose | Per-context formatting helper | ✅ |
| 84 | Calendar | Gregorian + optional Hijri | Gregorian is storage and default; Hijri display is a user setting | ✅ |
| 85 | Switching language mid-form or route | Preserve state and route | No reload; form values must survive the switch | ✅ |

---

## 12. Preventive Maintenance, Vendors & Billing

| E # | Edge case | Decision | Implementation implication | Status |
|---|---|---|---|---|
| 86 | Preventive job missed multiple cycles | Generate only the last cycle | Avoids a flood of work orders after downtime | ✅ |
| 87 | Previous preventive work order still open | Alert the manager | Do not auto-skip and do not silently create a duplicate | ✅ |
| 88 | Recurrence type | Both: fixed interval and from completion | Schedule has a `mode` field | ✅ |
| 89 | Vendor quote approval | Manager approves | Permission `quote.approve`; status flow Draft → Submitted → Approved/Rejected | ✅ |
| 90 | Vendor invoice | Must be linked to a work order | `work_order_id` is required on vendor invoices | ✅ |
| 91 | Currency and rounding | EGP only, `numeric(12,2)` | Resolves D4(b); add `currency` column defaulted to `EGP` for forward compatibility | ✅ |
| 92 | Duplicate or late Stripe webhooks | Idempotency by event id + a processed-events table | Verify signatures; ignore already-processed events | ✅ |
| 93 | Payment failure or refund | Explicit state machine + timeline | Document the invoice/payment states and allowed transitions | ✅ |

> **Follow-up:** Q92 and Q93 are detailed in Section 17 (Q112–Q116). `Plan.md` D4 supersedes Q92's Stripe test-mode answer for the MVP: no gateway dependency is added in P11, and the manual payment path is the only implemented one.

---

## 13. Dashboard, Reports, Deletion & Demo

| E # | Edge case | Decision | Implementation implication | Status |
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
9. **Q91 vs Q78:** Resolves the "no currency" contradiction: **EGP only**. `Plan.md` D4 now settles placement and gateway: billing is the last phase, EGP-only, and **no Stripe integration in the MVP**; Q92's Stripe test-mode answer is a future option, not a P11-T2 requirement.

---

## 15. Open Parameters (all adopted — see Plan.md §0.3)

> **Adopted 2026-11-26.** Every value in this table is now binding and is recorded in
> `Plan.md` §0.3. The column is `E #` because these parameters belong to the rulings in
> this file, not to the answers file.

| Related E # | Parameter | Adopted value |
|---|---|---|
| 10 | Auto-expiry for pending residents | 14 days |
| 32 | Building shown on reports | Current building, with history kept |
| 40 | Priority for emergency-flow requests | Critical, adjustable by the manager |
| 41 | Editing a Closed request | No; edits stop at Resolved |
| 42 | Child work orders on cancellation | Cancel every non-completed one |
| 46 | Auto-close after resolution | 7 days, with a reminder at day 3 |
| 47 | Work-order → request status aggregation | The truth table in `packages/shared/src/work-order-aggregation.ts` |
| 48 | Technician response timeout | 30 min Critical · 4 h High · 24 h otherwise |
| 55 | Stale in-progress threshold | 24 hours |
| 64 | SLA on reopen | New resolution clock, same response result |
| 67 | Pending-upload TTL | 24 hours |
| 70 | R2 object retention after soft delete | 30 days, then purge |
| 79 | Redis outage | Reads work; writes that need queues fail closed |
| 95 | CSV row limit | 100,000 rows |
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
- **Billing integrity:** overpayment and concurrent-payment refusal (Q101–Q102); zero/negative amounts (Q103); payment audit fields and append-only receipts (Q104–Q105); issued-invoice and line immutability (Q106–Q107); PDF hash/size and no re-render (Q108–Q109); issuance failure/retry/concurrency (Q110–Q111); payment/refund states and bounds (Q112–Q113); webhook signature, duplicate, out-of-order, and tenant resolution (Q114–Q116).
- **Demo:** quotas and disabled email (Q100); sandbox isolation (Q99).

---

## 17. Billing Integrity Safeguards (E-101 … E-116)

> **When these rulings apply:** from P11-T2 onward. They extend Section 12 (Q86–Q93) and do **not** change the shared invoice state machine (`draft → issued → partially_paid → paid | void`), Q90's `invoices.work_order_id NOT NULL`, or the EGP-only `numeric(12,2)` money rules. P11-T2 was delivered on 2026-12-03; A–F are implemented and tested (2026-12-04 follow-up and P12-T2), and G–H are specifications for work that is **not** implemented. Each entry states its implementation state.
>
> **Conflict note:** the instruction file describes this as a pre-P11-T2 documentation pass, but the repository already contains P11-T2 (`project.md` §28). These entries record reality rather than pretend the implementation has not happened, and they add no completion claim for anything unimplemented.

### 17.1 A–B. Overpayment and Concurrent-Payment Protection

**Q101 — Can a payment exceed the invoice's outstanding balance?**
- **Scenario:** An operator records `121.07` EGP against an invoice whose committed payments leave `121.06` outstanding.
- **Expected behavior:** No. The server computes `outstanding = invoice.total − Σ(committed payments)` from stored rows, in integer piasters, and refuses any amount greater than that. An amount equal to the outstanding balance is accepted and settles the invoice. The client never supplies a balance or a total. Payments are accepted only on `issued` or `partially_paid` invoices; a draft or void invoice answers `409 ILLEGAL_TRANSITION`.
- **Enforcement layer:** Domain (`assertPaymentWithinBalance`) → API service (`recordPayment` locks the invoice, sums receipts, then inserts and derives the status in one transaction) → PostgreSQL (`payments_billing_guard` re-sums under the same row lock and raises `23514`). The database check is the backstop, not the first line.
- **Failure behavior:** `400 PAYMENT_EXCEEDS_BALANCE` with the remaining balance in `details`; no payment row, no invoice-status change. A direct SQL insert past the total fails with `23514`. An overpayment attempt never becomes a receipt that is later "corrected".
- **State:** ✅ implemented and tested in P11-T2 (API, shared, database, and live run).

**Q102 — Two payment requests arrive for the same invoice at the same time.**
- **Scenario:** Two cashiers each submit a payment that fits the balance only if the other does not exist.
- **Expected behavior:** The requests serialize on the invoice. Each transaction locks the invoice row with `SELECT … FOR UPDATE`, recalculates the outstanding balance from committed payments inside that transaction, inserts one receipt, and updates the invoice status atomically. With PostgreSQL's default `READ COMMITTED`, the second transaction waits for the first commit and then sees its receipt, so it cannot accept a stale balance. Frontend validation or a balance check outside the transaction is not a safeguard.
- **Enforcement layer:** API service row lock; PostgreSQL trigger repeats the sum under the same lock. The shared overpayment rule is the single calculation used by both.
- **Failure behavior:** One request succeeds and the other answers `400 PAYMENT_EXCEEDS_BALANCE`; the sum of receipts never exceeds the total. If PostgreSQL aborts the transaction for a deadlock (`40P01`) or serialization failure (`40001`), no payment row exists and the API answers `409 CONFLICT` with `Retry-After: 1`; the write did not happen and the caller may retry.
- **State:** ✅ implemented and tested. The integration suite forces the race: two `60.00` payments against `100.00` yield one `201` and one `400` (one receipt, `partially_paid`, balance `40.00`); two concurrent `50.00` payments both commit and settle the invoice. The error handler maps a wrapped `40001`/`40P01` to `409`, unit-tested through both codes.

**Q103 — A payment is zero or negative.**
- **Scenario:** A caller sends `0.00`, `-1.00`, or another non-positive amount.
- **Expected behavior:** Zero is not a valid payment and is not a no-op; negative amounts are invalid. Both must be refused with a stable `400` validation error and must not create a receipt or change the invoice.
- **Enforcement layer:** Request contract (`positiveMoneyAmountSchema` refuses zero and a minus sign) → shared overpayment guard (still refuses zero as a domain invariant) → PostgreSQL `payments_amount_range` CHECK (`amount > 0`).
- **Failure behavior:** Zero and negative values return `400 VALIDATION_ERROR` on the field path and write nothing. The HTTP test covers `0`, `0.00`, `00.00`, and `-1.00`, then proves the invoice still has no receipts and its full balance.
- **State:** ✅ implemented and tested (2026-12-04). The database backstop is unchanged; the zero path no longer reaches the shared `RangeError`.

### 17.2 C. Payment Auditability

**Q104 — What must a successfully recorded payment retain?**
- **Scenario:** A cash, bank-transfer, or cheque receipt is recorded against an issued invoice.
- **Expected behavior:** The receipt retains its amount, its currency (EGP, inherited from the immutable invoice), its method, its optional provider/bank/cheque reference, the related invoice, the recording member, and two distinct times: `received_at` (when the money was asserted to arrive) and `created_at` (when the server recorded the row). The payment does not duplicate a currency column: `invoices.currency` is frozen to `EGP` for the invoice's lifetime, so the linked receipt cannot silently change currency; a future multi-currency decision must store the payment's own currency explicitly. The actor comes from the verified session membership, never from the request body. `created_at` is server-generated and is the authoritative record time; `received_at` never replaces it. The client cannot name a different tenant, member, or server timestamp.
- **Enforcement layer:** `payments` columns (`recorded_by_member_id` `NOT NULL`, composite tenant FKs), strict request schemas, the service's `scope.membershipId`, and the absence of any update/delete route. A database trigger refuses moving a receipt to another invoice or tenant and refuses a direct delete.
- **Failure behavior:** Missing recorder → `23502`; recorder or invoice from another tenant → `23503`; direct delete → `23514`; a client-supplied `recordedByMemberId`, `tenantId`, or `createdAt` is rejected by the strict contract. No partial receipt is written.
- **State:** ✅ implemented and tested in P11-T2.

**Q105 — Are failed payments and refunds represented as payment records?**
- **Scenario:** A payment attempt is rejected, or a captured payment is later refunded.
- **Expected behavior:** The current manual flow records only successful captures. A rejected attempt is not a `payments` row and does not affect the balance; it is an API error/log entry, not a financial timeline event. Refunds are not implemented. When added, they must be append-only `payment_refunds` rows attached to a captured payment (amount, currency, actor, server time, provider reference, reason), never negative `payments` and never an edit or delete of the original receipt. Invoice-level correction remains `void` plus a replacement, or a dedicated credit note, so financial history is preserved.
- **Enforcement layer:** Current schema, service, and delete guards for receipts; future `payment_refunds` table with tenant/invoice/payment FKs, domain bounds, and database checks; internal activity events for refunds.
- **Failure behavior:** A rejected attempt returns `4xx` and writes no row. A future refund above the captured amount minus prior refunds returns a stable `400`/`409`; a refund against a failed or pending payment is `409`; direct edits or deletes of refunds/receipts are refused by the database. Unimplemented endpoints must answer `404`, never silently succeed.
- **State:** 📝 refunds specified, not implemented; ✅ failed attempts cannot mutate a balance and receipts are append-only.

### 17.3 D. Issued Invoice Immutability

**Q106 — Can an issued invoice be edited in place?**
- **Scenario:** A user tries to change the number, job, lines, prices, tax, total, currency, or PDF metadata after issue.
- **Expected behavior:** No. Once issued, the invoice number, work-order reference, creator, currency, subtotal, tax, total, tax rate, and issue-PDF fields are frozen; lines cannot be inserted, updated, or deleted. A draft remains editable under the existing version check. The API exposes no general post-issue edit route, and the due date is operational metadata outside the frozen financial fields.
- **Enforcement layer:** API `PATCH` is draft-only and answers `409 INVOICE_ALREADY_ISSUED`; shared transitions; PostgreSQL `invoices_billing_guard` and `invoice_lines_billing_guard` raise `23514`; optimistic `version` rejects a stale writer with `409 STALE_VERSION`.
- **Failure behavior:** A rejected edit changes nothing. A direct SQL update to a frozen field fails with `23514`; a line write fails with `23514`; a stale version is `409 STALE_VERSION`. Payment registration may update only status/version/bookkeeping fields, never the financial snapshot.
- **State:** ✅ implemented and tested in P11-T2.

**Q107 — How is an issued invoice corrected?**
- **Scenario:** An issued invoice is wrong and must be replaced.
- **Expected behavior:** Void it with a non-empty reason (at most 500 characters), then issue a replacement for the same work-order reference. The void keeps the number, lines, and issue PDF; it does not delete history. `paid → void` is refused because settled money is reversed by a credit note, not by editing the invoice. One live invoice exists per work order; voiding frees the job for its replacement; an invoice number is never reused.
- **Enforcement layer:** Shared invoice transition table and `assertInvoiceTransition`; service `void`; database status/void CHECKs and `invoices_billing_guard`; partial unique index `(tenant_id, work_order_id) WHERE status <> 'void'`.
- **Failure behavior:** Missing reason → `400 VALIDATION_ERROR` at the contract (and `409` in the shared guard); `paid → void` → `409 ILLEGAL_TRANSITION`; a replacement without voiding → `409 CONFLICT` (or `23505` at the index); direct invoice deletion → `23514`. No partial correction is committed.
- **State:** ✅ implemented and tested in P11-T2.

### 17.4 E–F. Immutable PDF Snapshot and Issuance Consistency

**Q108 — Is the issued PDF immutable?**
- **Scenario:** A template, organization name, invoice status, or payment history changes after issue.
- **Expected behavior:** Issue renders the document once from the locked invoice snapshot, stores the bytes in private object storage, and pins the object key, SHA-256 hash, byte size, and creation time on the invoice. Downloads verify hash and size and serve those exact bytes. An issued invoice is never re-rendered, even if its status later changes or it is voided. Missing or altered bytes are an error, not a reason to generate a new document.
- **Enforcement layer:** API `issue`/`pdf` service, `StorageDriver` (local/in-memory in development and tests, R2 in production), database `invoices_pdf_matches_status` and snapshot-shape CHECKs. Object keys are tenant-scoped and private (`invoices/<tenant>/<invoice>.pdf`).
- **Failure behavior:** Missing object, hash mismatch, or size mismatch → `409 INVOICE_PDF_MISSING`; no fallback render. A draft may still be previewed with a fresh render, but that preview is never stored as the issued document. The R2 production driver is P13 work; the current mechanism is implemented against the storage interface.
- **State:** ✅ mechanism implemented and tested; ⚠️ the R2 driver is not built yet.

**Q109 — Which fields belong to the immutable snapshot?**
- **Scenario:** A reader opens the issued PDF months later.
- **Expected behavior:** The document contains the organization name, the invoice number, the status at issue (`issued`), the issue and due dates (formatted in the organization's timezone), the work-order title, the request code/title, the property/unit, the currency (`EGP`), line descriptions and amounts, subtotal, tax rate and tax, total, and the generation timestamp. The stored bytes are the template version; there is no separate mutable template reference. Later payment receipts and later status changes stay in the database and timeline and are deliberately not printed into the old document. No resident name, phone, or email is added by the PDF layer.
- **Enforcement layer:** `renderInvoiceDocument` receives a snapshot of the locked invoice; the service stores the bytes; the PDF route serves them. Tests assert the invoice number and EGP total, and the PDF driver tests cover Arabic shaping.
- **Failure behavior:** A missing required field is a template defect; it is fixed for future issues, not by re-rendering or replacing an already issued document. Existing issued bytes remain untouched. The issue path builds an explicit snapshot (`status: 'issued'`, `issuedAt`, `dueAt`) inside the lock; the document therefore prints **Issued/صادرة**, not Draft. A missing due date prints "Not set" rather than borrowing the "Not issued yet" label.
- **State:** ✅ implemented and tested (2026-12-04). The billing integration test asserts the Arabic HTML contains `صادرة` and neither `مسودة` nor `لم تُصدر بعد`; immutability after issue/void is unchanged.

**Q110 — What happens if PDF generation, upload, or the database update fails during issue?**
- **Scenario:** Chromium fails, object storage is unavailable, or the database update rolls back.
- **Expected behavior:** An invoice becomes `issued` only after the render, the upload, and the database update all succeed. A render or upload failure leaves the invoice as a draft with no PDF reference. A database failure rolls back the status and best-effort deletes the uploaded object. Retrying issue on a draft is safe and uses the same deterministic object key, overwriting any orphan from the failed attempt. A crash between upload and database commit can leave an orphan object; retry overwrites it, and a reconciliation job must find stored invoice objects with no issued row. A database transaction cannot include the external object-storage write; the design is recoverable, not falsely atomic.
- **Enforcement layer:** Service transaction and try/catch around the snapshot update; deterministic key; database CHECK requiring a complete snapshot whenever status is `issued`/`partially_paid`/`paid`; storage interface.
- **Failure behavior:** No invoice is marked issued without a valid snapshot; the draft remains retryable. A missing/altered snapshot later is `409 INVOICE_PDF_MISSING`. Cleanup failure is swallowed, so a crash between upload and commit can still leave an orphan object; retry overwrites the deterministic key.
- **State:** ✅ safe issuance state, retry, and failure handling are implemented and tested (2026-12-04): render failure, upload failure, and a forced database-update failure each leave a draft with no key and no object, and each retry succeeds. **Orphan reconciliation landed in P12-T2:** the worker cleanup sweep reads the tenant's draft invoices with no snapshot (`findOrphanInvoiceCandidates`), computes the deterministic key, and deletes the object only when it exists; the database query and the sweep each have a test.

**Q111 — How are duplicate or concurrent issuance attempts and invoice numbers handled?**
- **Scenario:** Two users issue the same draft simultaneously, or two drafts are created at the same time.
- **Expected behavior:** The invoice number is allocated atomically at draft creation (`INV-000001`), never at issue, and is unique per tenant. A voided invoice keeps its number; a number is never reused. One live invoice exists per work order. Issue locks the invoice row, checks its version and `draft` status, and only one concurrent request can commit `issued`; the other answers `409 INVOICE_ALREADY_ISSUED`. The partial unique index and unique `(tenant, invoice_number)` are the database backstops.
- **Enforcement layer:** `nextInvoiceNumber` upsert; unique constraints; partial unique index; service `FOR UPDATE` and version check; database trigger.
- **Failure behavior:** Duplicate issue → `409 INVOICE_ALREADY_ISSUED`; duplicate live invoice or number → `23505`; a failed draft creation rolls back its counter increment, while a number committed on a created draft stays consumed even if that draft is later voided. A failed issue leaves the draft retryable and allocates no new number. No duplicate PDF side effect is committed.
- **State:** ✅ allocation and conflict rules implemented; two concurrent issue attempts are tested and produce one `200` and one `409` (`INVOICE_ALREADY_ISSUED` or `STALE_VERSION`) with one rendered document.

### 17.5 G. Payment Failure and Refund Lifecycle

**Q112 — What are the payment states, and which ones affect the invoice?**
- **Scenario:** A payment is pending, succeeds, fails, or is refunded.
- **Expected behavior:** P11-T2 is manual capture only: every persisted `payments` row is treated as a successful capture, and there is no `pending` or `failed` status in the current schema. If a provider integration is later scoped, a payment has `pending → succeeded | failed`, and a succeeded payment has `succeeded → partially_refunded | refunded`. Pending and failed never reduce the invoice balance; only succeeded amounts count. A succeeded capture is never mutated back to failed. Failed attempts are retained as provider-event/audit records, not as successful receipts. The existing invoice state machine is unchanged.
- **Enforcement layer:** Current service and database for successful captures; future payment-status/event tables, domain transitions, and webhook idempotency for provider states.
- **Failure behavior:** A payment on a draft or void invoice → `409 ILLEGAL_TRANSITION`; an invalid payment-state transition → `409`; a duplicate provider event is a no-op; no balance changes for pending or failed. Unimplemented provider states must not be silently accepted.
- **State:** 📝 provider payment states specified, not implemented; ✅ current manual captures only.

**Q113 — How are refunds bounded, and do they change the invoice status?**
- **Scenario:** A captured payment is partially or fully refunded.
- **Expected behavior:** Refunds are append-only rows attached to a captured payment. The amount must be greater than zero and no greater than `captured amount − prior refunds`; partial and full refunds are allowed. Each refund records its amount, currency, actor, server time, provider reference, and reason. Never create a negative payment, delete a receipt, or edit the original. Because the shared invoice state machine has no `refunded` states, a refund does not silently roll back `paid`/`partially_paid`; `refundedAmount` and `netCollected` are derived separately. Invoice-level correction remains a credit note or `void` plus replacement. If the product later requires a `refunded` invoice status, that is an explicit state-machine change and migration, not an implicit side effect.
- **Enforcement layer:** Future `payment_refunds` table with tenant/invoice/payment FKs and CHECKs, domain refund bound, internal activity event `payment_refunded`.
- **Failure behavior:** A refund above the remaining captured amount → stable `400 REFUND_EXCEEDS_CAPTURED`; a refund against failed/pending money → `409`; a duplicate provider refund event is idempotent; direct edit/delete → `23514`; the invoice status is unchanged. No partial refund is committed on failure.
- **State:** 📝 specified, not implemented.

### 17.6 H. Payment Provider Webhook Idempotency

**Q114 — How is a provider webhook authenticated and deduplicated?**
- **Scenario:** A provider sends the same event twice, or an attacker posts a forged event.
- **Expected behavior:** Verify the provider signature over the raw request body before parsing; a bad signature writes nothing and returns `400`/`401`. Record every accepted event in a processed-events table with a unique `(provider, provider_event_id)`. Insert the event row and apply the corresponding business change in the same database transaction. A duplicate event returns `200` with no second business effect. Unknown but authenticated event types are recorded and ignored. Provider event IDs are the idempotency key, not the payload's tenant or invoice fields.
- **Enforcement layer:** Future provider adapter/webhook route, signature verification, unique processed-events constraint, and a single database transaction. The processed-events table is an integration/audit record, distinct from the user-facing activity timeline. No Stripe package, route, or dependency is part of P11-T2.
- **Failure behavior:** Bad signature → no writes. Duplicate → no second payment/refund. A database failure rolls back both the event row and the business change, so the provider's retry can process it cleanly. Unprocessed events remain retryable; nothing is silently marked processed.
- **State:** 📝 specified, not implemented; Q92 remains a future requirement.

**Q115 — What if webhook events arrive out of order or processing fails?**
- **Scenario:** A refund event arrives before the success event, a retry follows a transient failure, or an event is delivered late.
- **Expected behavior:** Store the provider event timestamp and the current provider-object state, and apply only monotonic transitions (`pending → succeeded`, `succeeded → partially_refunded | refunded`). A stale or earlier event is a no-op. A refund before success is deferred/quarantined and retried, or reconciled by fetching the authoritative provider state; it is never applied blindly to a nonexistent capture. If processing fails, roll back the event row and the business change and return `5xx` so the provider retries; after a bounded number of attempts, dead-letter the event with a Sentry alert. No partial payment/refund is visible and no duplicate effect is created.
- **Enforcement layer:** Future webhook worker/handler, event table with status/attempts, unique event key, transaction, and retry/dead-letter policy.
- **Failure behavior:** `5xx` asks the provider to retry; stale events are no-ops; poison events go to dead-letter with an alert; the invoice changes only when a valid event commits.
- **State:** 📝 specified, not implemented.

**Q116 — How are the tenant and invoice resolved from a webhook?**
- **Scenario:** A provider event references a payment, but the webhook body contains a tenant ID, invoice ID, or metadata that could be forged.
- **Expected behavior:** Resolve the tenant, invoice, and payment from a server-side mapping created before the provider call (for example, a payment-intent/provider-object row keyed by the provider reference). Never trust `tenant_id`, `invoice_id`, customer metadata, or any other tenant identifier supplied in the webhook body. Set the tenant context from the resolved row so RLS applies. An unknown or ambiguous mapping returns `200`/`202` with no writes and raises a Sentry event; it never guesses a tenant. Composite tenant FKs make cross-tenant references impossible at the database.
- **Enforcement layer:** Future provider-object/payment-intent table under RLS, signature verification, server-side resolution, and the existing tenant transaction wrapper.
- **Failure behavior:** Unknown mapping → no writes and an alert. A cross-tenant reference is refused by the composite FK/RLS. The event is retried or reconciled manually; no record is written into the wrong tenant.
- **State:** 📝 specified, not implemented.
