# LinkedIn post

> Paste the text between the rules. Everything else on this page is context for you, not for the post.

---

I spent the last stretch building FixFlow: a multi-tenant maintenance platform for facilities teams
— residents report a fault, a technician fixes it against an SLA, and a manager can finally see the
numbers.

The hard part was never the CRUD. It was making the boring guarantees actually hold.

→ Tenant isolation enforced twice: `tenant_id` on every row, composite foreign keys, and PostgreSQL
row-level security underneath, so a forgotten filter returns nothing instead of somebody else's
data.

→ Authorisation that is deny-wins over a permission catalogue. Six shipped roles, plus tenant-defined
ones — an auditor with two read permissions and nothing else.

→ Arabic as a first-class language, not a translation layer: logical CSS properties for RTL, an
Arabic-correct PDF export, and a build that fails when one catalogue drifts from the other.

→ The failure cases are tested, not asserted: concurrent edits, retried queue jobs, duplicate invoice
numbers, cross-tenant reads, a deleted record's code.

→ 1,479 automated tests, and a deployment anyone can open right now:

**Live demo:** https://fixflow-amjadibrahim218-3119s-projects.vercel.app
Sign in with `owner@acme.example.com` / `FixFlow!Demo2026` — two seeded tenants, 80 requests, 58 work
orders, so you can try isolation yourself.

**Code:** https://github.com/AmjadIbrahim1/fixflow
**Spec:** 29 SRS documents, ERD and use-case diagrams in `docs/deliverables/`

Stack: React 19 · Express 5 · PostgreSQL 18 · Drizzle · Redis + BullMQ · S3/R2 · Sentry — deployed
on Vercel, Render and Neon.

If your team runs maintenance on a spreadsheet and a group chat, I would like to hear what breaks
first.

#FullStack #TypeScript #PostgreSQL #MultiTenancy #SoftwareEngineering #OpenSource #React #NodeJS

---

## Notes for the person posting

- **The first two lines are the hook.** LinkedIn collapses the post after roughly two lines, so
  "The hard part was never the CRUD" has to sit above the fold.
- **Links in the body, not only in a comment.** The demo link is the point of the post; pin it by
  posting it as plain text rather than attaching a preview.
- **Do not attach a screenshot of the code.** One screenshot of the dashboard in Arabic does more
  than four of an editor.
- **Suggested image order:** the dashboard in Arabic, then the register screen with the demo banner.
  Both are in `docs/images/`.
- **Hashtags:** five is plenty; `#MultiTenancy` and `#PostgreSQL` are what a technical hiring manager
  actually filters on.
