# Backup and restore (P13-T18)

> Closes F4 of the final security audit: "confirm database recovery and run one
> restore drill". The drill was executed on 2026-12-09 against the local
> PostgreSQL 16 cluster (see §4), it found a real defect in the schema, and the
> defect is fixed. Nothing in this document claims that the hosted Neon project
> has point-in-time recovery enabled: that is a setting on the account, and
> §2 is how to confirm it in one minute.

## 1. What has to survive, and how long we may lose it

| Store    | Contents                                                        | Loss impact                                                    |
| -------- | --------------------------------------------------------------- | -------------------------------------------------------------- |
| Postgres | tenants, requests, work orders, SLA, billing, members, sessions | total loss of the product's state                              |
| R2       | uploaded photos and PDF exports                                 | requests keep working; attachments 404 and must be re-uploaded |
| Redis    | job queues, realtime pub/sub, rate-limit counters               | jobs in flight are lost; sessions fall back to Postgres        |
| Secrets  | `.env.production` values (outside the repo)                     | rotates everything; see §6                                     |

Targets for the demo deployment:

| Target                   | Value   | How it is met                                                    |
| ------------------------ | ------- | ---------------------------------------------------------------- |
| RPO (max data loss)      | 15 min  | Neon history retention, plus a nightly logical dump offsite      |
| RTO (time to be serving) | 1 h     | Neon branch/PITR restore, or a logical restore into a new branch |
| Drill frequency          | 90 days | §5                                                               |

## 2. Confirm Neon point-in-time recovery before launch

Neon keeps a restore history window per branch; the window depends on the plan
(free plans are short, paid plans are longer). Confirm it rather than assuming:

1. Neon Console → project → **Branches** → the production branch → the
   **History** / **Restore** control. If it offers a timestamp scrubber, PITR is
   on and the scrubber shows how far back it goes.
2. Or with the CLI:

   ```sh
   neonctl branches list --project-id <project-id>
   neonctl branches create --project-id <project-id> --name restore-drill \
     --parent production --timestamp 2026-12-09T12:00:00Z
   ```

3. Record the retention window in the deployment notes. If it is shorter than
   the RPO target above, either upgrade the plan or shorten the dump interval
   in §3 so the dump is the guarantee, not the fallback.

Neon's default role can create `pg_trgm` and `unaccent`, which the schema needs.

## 3. Nightly logical backup (provider-independent)

A dump is what makes the data portable — to a different host, a local drill, or
a version of the schema from last week. Run it nightly and keep it off the
database host.

```sh
# custom format, compressed, created by the owner role
pg_dump --format=custom --compress=6 --no-owner --no-privileges \
  --file=fixflow-$(date -u +%Y%m%dT%H%M%SZ).dump "$DATABASE_URL"

# encrypt before it leaves the host (age or gpg), then push to object storage
age -r "$BACKUP_AGE_RECIPIENT" -o fixflow-*.dump.age fixflow-*.dump
rclone copy fixflow-*.dump.age r2:fixflow-backups/postgres/
```

Retention: 30 daily dumps, 12 monthly. A dump that has never been restored is a
hypothesis, not a backup — §5 is the only reason to trust it.

The same command works from the compose profile without the host tools:

```sh
docker exec fixflow-postgres pg_dump -U fixflow_owner -d fixflow \
  -Fc -Z6 -f /tmp/fixflow.dump
docker cp fixflow-postgres:/tmp/fixflow.dump ./fixflow.dump
```

## 4. Restore a logical dump into a new database

Two shapes, both verified by the drill:

### 4.1 Same cluster (what the drill does)

Roles already exist, so a plain restore preserves ownership and grants:

```sh
createdb -O fixflow_owner fixflow_restore_drill
pg_restore -U fixflow_owner -d fixflow_restore_drill fixflow.dump
```

### 4.2 A fresh branch or project (roles differ)

`pg_dump` never contains roles — they are cluster objects. Restore without
ownership, then let the migrations recreate the three roles and their grants:

```sh
createdb fixflow_restored
pg_restore --no-owner --no-privileges -d fixflow_restored fixflow.dump

# Recreate fixflow_app / fixflow_discovery / fixflow_readonly with real
# passwords, then re-apply grants and default privileges.
DATABASE_URL=postgresql://<owner>@<host>/fixflow_restored \
  APP_ROLE_PASSWORD=... DISCOVERY_ROLE_PASSWORD=... READONLY_ROLE_PASSWORD=... \
  pnpm db:roles
```

Then verify, and only then repoint the API and worker:

```sql
-- the same numbers the source reports
select count(*) from organizations;
select count(*) from organization_members;
select count(*) from maintenance_requests;
select count(*) from work_orders;
select count(*) from drizzle.__drizzle_migrations;

-- isolation survived the restore: 36 tables forced, 39 policies, 0 rows
select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public' and c.relkind = 'r' and c.relforcerowsecurity;
select count(*) from pg_policies where schemaname = 'public';
```

Connect _as `fixflow_app`_ and confirm the app sees nothing without a tenant
context. A restore that loses `ENABLE/FORCE ROW LEVEL SECURITY` or the grants
hands every tenant to every other tenant, and row counts alone would not show it.

## 5. Drill record — 2026-12-09

Environment: Docker `fixflow-postgres` (PostgreSQL 16), development data
(70 organizations, 166 users, 147 requests, 23 work orders), `pg_dump -Fc -Z6`.

| Step                                   | Result                                                                                       |
| -------------------------------------- | -------------------------------------------------------------------------------------------- |
| Dump                                   | 389 792 bytes, sha256 `3790398491b4…43b0d6`                                                  |
| Restore into `fixflow_restore_drill`   | exit 0, **2.70 s**                                                                           |
| Tables / policies / RLS forced         | 42 / 39 / 36 — identical to the source                                                       |
| Migration rows                         | 41 — identical                                                                               |
| `maintenance_requests` / `work_orders` | 147 / 23 — identical                                                                         |
| `users` / `organization_members`       | 166 / 103 — identical                                                                        |
| `activity_events`                      | 319 — identical                                                                              |
| Isolation on the restored copy         | as `fixflow_app`: **0** requests, **0** work orders visible                                  |
| Role attributes (local)                | owner superuser; app `NOBYPASSRLS`; discovery `NOLOGIN NOBYPASSRLS` (no password configured) |

### 5.1 What the drill caught

The first restore **failed**: 29 objects were lost, starting with the whole
`maintenance_requests` table. `pg_restore` runs with an empty `search_path`, and
the generated column `search_text` inlines `normalize_arabic()`, which called
`unaccent()` unqualified. In the live database that resolves through `public`;
inside the restore it does not. The function now calls `public.unaccent(...)`
(`packages/db/sql/search.sql`), and the re-run restored every object with no
warnings.

The lesson generalizes: a restore proves the _dump plus the function bodies_
are self-contained, not just the DDL that happened to be convenient locally.

## 6. What is outside this runbook

- **R2 objects.** Enable object versioning (or a lifecycle rule) on the upload
  bucket; the signed URLs the API hands out expire, so a restored row without
  its object is a broken attachment, not a broken row.
- **Redis.** Treat it as disposable. BullMQ jobs that were queued when the
  instance died are gone; the SLA, reminder and preventive sweeps re-derive
  their work from Postgres on their next tick, which is why they are scans and
  not one-shot jobs.
- **Secrets.** Rotating a database password means updating Render and Vercel
  environment values and redeploying. Keep the previous value until `/health/ready`
  is green on the new one.
- **The hosted project itself.** §2 and §3 are owner actions on accounts this
  repository does not control; they are checklist items in
  [`production-demo.md`](./production-demo.md) §9.

## 7. Re-drill checklist (every 90 days)

1. Dump the current database; record size and hash.
2. Restore into a scratch database; compare the six counts above.
3. Connect as `fixflow_app` and confirm 0 cross-tenant rows.
4. Confirm `/health/ready` against the restored database by pointing a staging
   API at it, then restore the staging connection string.
5. Put the date, duration and any defect found in this table.
