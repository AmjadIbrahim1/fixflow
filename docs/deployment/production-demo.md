# Production demo deployment (P13-T4)

This is the from-scratch path for the hosted demo: **Neon Postgres**, **Upstash
Redis**, **Cloudflare R2**, **Resend**, **Sentry**, **Render** (API + worker), and
**Vercel** (web). It assumes the images from P13-T3 are published:

```sh
git tag -a v0.2.0 -m "production demo" && git push origin v0.2.0
```

`render.yaml` pins `ghcr.io/amjadibrahim1/fixflow-{api,worker}:0.2.0`. Update both
`image.url` values when you publish a different tag.

The demo tenant comes from the seed (P13-T6): `admin@nile.demo` /
`FixFlow!Demo2026`, plus `manager@`, `tech@`, `resident@`, `employee@`,
`vendor@`, and `pending@nile.demo` with the same password.

> **Do not run the seed against a production database by accident.** It refuses
> `NODE_ENV=production` unless `SEED_ALLOW_PRODUCTION=true`; a demo host sets that
> deliberately, once.

---

## 1. Environment matrix

`sync: false` in `render.yaml` means Render prompts for the value at Blueprint
creation. Everything in the "Secret" column must come from the provider, never
from git.

| Variable                        | Local / CI                   | Production demo                                 | Secret  |
| ------------------------------- | ---------------------------- | ----------------------------------------------- | ------- |
| `NODE_ENV`                      | `development` / `test`       | `production`                                    | no      |
| `LOG_LEVEL`                     | `debug` / `warn`             | `info`                                          | no      |
| `API_PORT` / `PORT`             | `4000`                       | `4000`                                          | no      |
| `DATABASE_URL`                  | `…@127.0.0.1:5433/fixflow`   | Neon **direct** owner URL, `?sslmode=require`   | **yes** |
| `DATABASE_URL_APP`              | `fixflow_app@127.0.0.1:5433` | Neon **pooled** URL for `fixflow_app`           | **yes** |
| `DATABASE_URL_DISCOVERY`        | empty (falls back)           | Neon **pooled** URL for `fixflow_discovery`     | **yes** |
| `APP_ROLE_PASSWORD`             | `fixflow_dev_password`       | generated, strong                               | **yes** |
| `DISCOVERY_ROLE_PASSWORD`       | empty                        | generated, strong                               | **yes** |
| `PGSSLMODE`                     | `disable`                    | (in the URLs)                                   | no      |
| `REDIS_URL`                     | `redis://127.0.0.1:6379`     | Upstash `rediss://default:…`                    | **yes** |
| `SESSION_SECRET`                | 32+ chars                    | Render `generateValue` (worker copies it)       | **yes** |
| `API_PUBLIC_URL`                | `http://127.0.0.1:4000`      | Render `RENDER_EXTERNAL_URL`                    | no      |
| `WEB_PUBLIC_URL`                | `http://127.0.0.1:5173`      | Vercel production URL                           | no      |
| `CORS_ORIGINS`                  | `http://127.0.0.1:5173`      | Vercel production URL                           | no      |
| `TRUST_PROXY_HOPS`              | `0`                          | `1` (Render terminates TLS)                     | no      |
| `STORAGE_DRIVER`                | `local`                      | `r2`                                            | no      |
| `STORAGE_LOCAL_DIR`             | `./uploads`                  | unused with R2                                  | no      |
| `R2_ACCOUNT_ID`                 | empty                        | Cloudflare account id                           | **yes** |
| `R2_ACCESS_KEY_ID`              | empty                        | R2 token key id                                 | **yes** |
| `R2_SECRET_ACCESS_KEY`          | empty                        | R2 token secret                                 | **yes** |
| `R2_BUCKET`                     | empty                        | `fixflow-uploads`                               | no      |
| `PDF_BROWSER_PATH`              | empty                        | `/usr/bin/chromium`                             | no      |
| `PDF_MAX_CONCURRENCY`           | `2`                          | `2`                                             | no      |
| `MAIL_DRIVER`                   | `smtp`                       | `resend`                                        | no      |
| `MAIL_FROM`                     | `FixFlow Dev <…>`            | verified Resend sender                          | no      |
| `SMTP_*`                        | Mailpit                      | unused                                          | —       |
| `RESEND_API_KEY`                | empty                        | Resend API key                                  | **yes** |
| `DEV_TEST_EMAIL`                | empty                        | empty                                           | no      |
| `WORKER_CONCURRENCY`            | `5`                          | `5`                                             | no      |
| `SENTRY_DSN`                    | empty                        | project DSN (empty = telemetry off)             | **yes** |
| `SENTRY_ENVIRONMENT`            | `development`                | `production`                                    | no      |
| `SENTRY_TRACES_SAMPLE_RATE`     | `0`                          | `0` (errors only)                               | no      |
| `RELEASE_VERSION`               | empty                        | the published image tag (`0.2.0`)               | no      |
| `QUEUE_BACKLOG_ALERT_THRESHOLD` | `500`                        | `500` (the `/health/queues` 503 point)          | no      |
| `VITE_SENTRY_DSN`               | empty                        | web project DSN (Vercel, **build-time**)        | no      |
| `VITE_SENTRY_ENVIRONMENT`       | build mode                   | `production` (Vercel, build-time)               | no      |
| `VITE_RELEASE_VERSION`          | empty                        | web release tag (Vercel, build-time)            | no      |
| `DEMO_MODE`                     | `false`                      | `true` for a public sandbox demo (docs/demo.md) | no      |
| `SANDBOX_REQUEST_QUOTA`         | `25`                         | `25` (requests one sandbox tenant may create)   | no      |

---

## 2. Neon Postgres

1. Create a Neon project near the Render region the Blueprint uses. `render.yaml`
   now pins **virginia** because the hosted Neon project is in `us-east-2`;
   co-locating cut the cross-region round trip out of every request. Create the
   database (the executed deployment uses the project's `neondb`; any name works
   as long as all three URLs agree).
2. Copy **two** connection strings from **Connect**:
   - the **direct** (non-pooled) owner URL — for migrations;
   - the **pooled** URL — for the app and worker.
3. Generate the two role passwords:

   ```sh
   openssl rand -hex 32   # APP_ROLE_PASSWORD
   openssl rand -hex 32   # DISCOVERY_ROLE_PASSWORD
   ```

   Hex, not base64: these passwords are embedded in `DATABASE_URL_APP` and
   `DATABASE_URL_DISCOVERY`, and a base64 `/`, `+`, or `=` would split the URL.

4. Run the migrations and create the roles from the repository root:

   ```sh
   export DATABASE_URL='postgresql://neondb_owner:<owner-pw>@<host>/fixflow?sslmode=require'
   export APP_ROLE_PASSWORD='<app-password>'
   export DISCOVERY_ROLE_PASSWORD='<discovery-password>'
   pnpm install --frozen-lockfile
   pnpm db:migrate
   ```

   **Expected output:**

   ```text
   [migrate] roles applied
   [migrate] bootstrap sql applied: 001_uuidv7.sql, search.sql
   [migrate] drizzle migrations applied
   [migrate] roles re-applied after migrations (catalogue writes revoked)
   ```

   The runner creates `fixflow_app` (`LOGIN`, `NOBYPASSRLS`) and
   `fixflow_discovery` (`LOGIN`, `BYPASSRLS`, `SELECT` on exactly the five
   discovery tables). It refuses the documented development password when
   `NODE_ENV=production`.

   > Neon's owner is a member of `neon_superuser`, which can create a
   > `BYPASSRLS` role. If your provider refuses that attribute to the migration
   > role, create `fixflow_discovery` with a superuser first: the migration fails
   > closed rather than deploying a worker whose scans silently return nothing.

5. Verify the roles:

   ```sh
   psql "$DATABASE_URL" -c "select rolname, rolcanlogin, rolbypassrls
     from pg_roles where rolname like 'fixflow_%' order by 1;"
   ```

   **Expected:**

   ```text
        rolname       | rolcanlogin | rolbypassrls
   -------------------+-------------+--------------
    fixflow_app       | t           | f
    fixflow_discovery | t           | t
    fixflow_readonly  | f           | f
   ```

   A discovery query with no tenant context now returns rows on Neon. Before
   P13-T4 it returned nothing there because Neon's owner is not a superuser and
   the tables use `FORCE ROW LEVEL SECURITY`.

6. Build the two connection strings for Render (the password is the one above):

   ```text
   DATABASE_URL_APP=postgresql://fixflow_app:<app-password>@<pooled-host>/fixflow?sslmode=require
   DATABASE_URL_DISCOVERY=postgresql://fixflow_discovery:<discovery-password>@<pooled-host>/fixflow?sslmode=require
   ```

   `DATABASE_URL` stays the **direct** owner URL; only the migration runner uses
   it, and DDL over a transaction pooler is the classic failure mode.

---

## 3. Upstash Redis

1. Create a Redis database in the region closest to the services, eviction
   **disabled** — a session store that evicts logs people out, and a queue that
   evicts loses jobs.
2. Copy the TLS URL; it starts with `rediss://`. This is the whole integration:
   the product speaks the Redis protocol through ioredis, so `REDIS_URL` is the
   only value that changes — no SDK, no second client.
3. Verify:

> **A Render Key Value instance also works** and needs no password —
> `redis://<resource-id>:6379` — and that is what the demo ran on until it moved
> to Upstash (§12.6). The switch was one environment variable per service; the
> Key Value service was left idle and then removed.

```sh
redis-cli -u "$REDIS_URL" ping
```

**Expected:** `PONG`.

The worker uses BullMQ blocking reads, so `maxRetriesPerRequest` is already null
on its connection; the API only needs ordinary commands.

---

## 4. Cloudflare R2

1. Create a private bucket named `fixflow-uploads`.
2. Create an **R2 API token** with **Object Read & Write**, restricted to that
   bucket. Record the access key id and secret.
3. Add a CORS policy (top-level navigation to a presigned URL does not need it,
   but direct browser fetches and any future viewer do):

   ```json
   [
     {
       "AllowedOrigins": ["https://<vercel-production-domain>"],
       "AllowedMethods": ["GET", "HEAD"],
       "AllowedHeaders": ["*"],
       "ExposeHeaders": ["ETag"],
       "MaxAgeSeconds": 3600
     }
   ]
   ```

4. Verify the token and bucket:

   ```sh
   AWS_ACCESS_KEY_ID=<key> AWS_SECRET_ACCESS_KEY=<secret> \
     aws s3api head-bucket --bucket fixflow-uploads \
     --endpoint-url https://<account-id>.r2.cloudflarestorage.com
   ```

   **Expected:** no output, exit code `0`.

The API and worker both construct the same `R2StorageDriver`
(`packages/shared/src/storage.ts`), so an upload written by the API is the exact
object the worker's signed export link serves. Links are SigV4 presigned GETs
with a short TTL; the bucket can stay private.

---

## 5. Resend

1. Add the sending domain (for example `fixflow.example.com`) and create the DNS
   records Resend shows. Wait for **Verified**.
2. Create an API key with send permission.
3. Verify from the worker:

   ```sh
   MAIL_DRIVER=resend RESEND_API_KEY=... MAIL_FROM='FixFlow <no-reply@fixflow.example.com>' \
     pnpm -C apps/worker mail:smoke
   ```

   **Expected:** the script prints the provider message id (or `ok`), and the
   inbox receives one message from the verified domain.

`MAIL_FROM` must use the verified domain; Resend rejects a mismatch with a
permanent failure, which the worker records as a bounce.

---

## 6. Sentry

Create three projects: `fixflow-api`, `fixflow-worker`, `fixflow-web`. Copy each
DSN. The SDKs are wired (P13-T5, see [`docs/observability.md`](../observability.md)):
the API and worker read `SENTRY_DSN` from Render, and the web app reads
`VITE_SENTRY_DSN` **at build time** on Vercel. Leaving any of them empty is a
supported production state (telemetry off for that process), not a broken
deploy.

1. Set `SENTRY_DSN` and `SENTRY_ENVIRONMENT=production` on both Render services,
   and `RELEASE_VERSION` to the image tag you pinned in `render.yaml`.
2. In the Vercel project, add `VITE_SENTRY_DSN`, `VITE_SENTRY_ENVIRONMENT=production`,
   `VITE_RELEASE_VERSION`, then **redeploy** — a Vite build bakes these values in,
   so changing them without a new deployment changes nothing.
3. Create the two alert rules in the Sentry projects (error rate, and a monitor on
   `/health/queues`); thresholds are in
   [`docs/observability.md` §4](../observability.md#4-alerts).
4. Verify a walkthrough event carries a request id and no PII: raise a request in
   the demo tenant and trigger a `5xx` (for example by stopping the API's Redis),
   then search Sentry for the `request_id` the browser showed.

---

## 7. Render (API + worker)

1. **New → Blueprint**, connect the repository, keep `render.yaml` at its root.
2. Fill every `sync: false` from the matrix above:
   `DATABASE_URL` (direct owner), `DATABASE_URL_APP` (pooled app),
   `DATABASE_URL_DISCOVERY` (pooled discovery), the two role passwords,
   `REDIS_URL`, `R2_ACCOUNT_ID` / `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY`,
   `MAIL_FROM`, `RESEND_API_KEY`, `SENTRY_DSN`, `RELEASE_VERSION` (the image tag),
   and (after Vercel exists) `WEB_PUBLIC_URL` and `CORS_ORIGINS`.
3. Deploy. The API runs `preDeployCommand` **before** it starts serving:

   ```text
   [migrate] roles applied
   [migrate] bootstrap sql applied: 001_uuidv7.sql, search.sql
   [migrate] drizzle migrations applied
   [migrate] roles re-applied after migrations (catalogue writes revoked)
   ```

   Render marks the deploy live only after `/health/ready` returns 200.

4. Verify the API:

   ```sh
   curl -fsS https://<api>.onrender.com/health/ready
   ```

   **Expected:**

   ```json
   { "status": "ok", "checks": { "database": "ok", "redis": "ok" } }
   ```

5. The worker log shows:

   ```text
   {"service":"fixflow-worker","consuming":["cleanup","email","notifications","reminders","exports"],"msg":"worker started"}
   ```

6. Seed the demo tenant **once** (Render Shell or a local run with the same
   direct URL):

   ```sh
   NODE_ENV=production SEED_ALLOW_PRODUCTION=true pnpm db:seed
   ```

   **Expected:** `demo tenant created` and the account table (`created: true` on
   the first run, `already present` on a second).

---

## 8. Vercel (web)

1. Import the repository; the project root is the repository root.
2. `vercel.json` sets the install/build commands and `apps/web/dist` as output.
3. Replace the placeholder Render host in **both** rewrites if your service URL
   differs from `https://fixflow-api.onrender.com` (Render appends a suffix when
   the name is taken; a custom domain is better).
4. Deploy. Copy the production domain.
5. Back in Render, set `WEB_PUBLIC_URL` and `CORS_ORIGINS` to
   `https://<vercel-domain>` and redeploy the API — the CSRF guard rejects a
   browser origin that is not on that list.
6. Verify the shell and the proxy:

   ```sh
   curl -fsS -o /dev/null -w '%{http_code}\n' https://<web>/
   curl -fsS -o /dev/null -w '%{http_code}\n' https://<web>/api/v1/auth/me
   ```

   **Expected:** `200` and `401` (the API's own JSON error), not `404`.

### Realtime on Vercel

Vercel rewrites proxy HTTP, but they do **not** carry WebSocket upgrades. The web
client therefore stays on Socket.IO's HTTP long-polling fallback when it is served
from Vercel. The channel still works (slower, one request at a time); for
websocket realtime, serve the web tier from the compose/nginx image (P13-T2) or a
host that supports upgrades, and point `API_UPSTREAM` at the API.

---

## 9. End-to-end verification

Run these against the public URLs and record the status/body:

```sh
# 1. API readiness
curl -fsS https://<api>.onrender.com/health/ready
# -> {"status":"ok","checks":{"database":"ok","redis":"ok"}}

# 1b. Queue backlog (503 above the threshold; see docs/observability.md §4)
curl -fsS https://<api>.onrender.com/health/queues
# -> {"status":"ok","threshold":500,"totalBacklog":0,…}

# 2. Login through the Vercel origin (same-origin cookie via the rewrite)
curl -i -c /tmp/cookies.txt -X POST https://<web>/api/v1/auth/login \
  -H 'content-type: application/json' \
  --data '{"email":"admin@nile.demo","password":"FixFlow!Demo2026"}'
# -> HTTP/1.1 200 OK
#    set-cookie: ff_session=…; Path=/; HttpOnly; Secure; SameSite=Lax

# 3. Authenticated read
curl -fsS -b /tmp/cookies.txt https://<web>/api/v1/auth/me
# -> 200 with the admin's identity and active tenant

# 4. An Arabic PDF (Chromium runs inside the API image)
curl -fsS -b /tmp/cookies.txt -o /tmp/requests.pdf \
  'https://<web>/api/v1/organizations/<tenant-id>/exports/requests.pdf?lang=ar'
# -> 200 application/pdf; `file /tmp/requests.pdf` says PDF document

# 5. An R2 round trip: upload a PNG on a request, open the returned signed URL
#    -> 200 image/png with the same bytes. The object is in fixflow-uploads.

# 6. Security headers on the web origin (P13-T18)
curl -fsSI https://<web>/ | grep -iE '^(content-security-policy|strict-transport-security|x-frame-options|referrer-policy)'
# -> the CSP from vercel.json, HSTS max-age=63072000; includeSubDomains; preload,
#    X-Frame-Options: DENY. The nginx image sends the same set.

# 7. The cross-tenant discovery role (P13-T18). The worker refuses to start if
#    this role cannot see every tenant, so a green worker is the positive result.
psql "$DATABASE_URL" -c "select rolname, rolcanlogin, rolsuper, rolbypassrls
  from pg_roles where rolname like 'fixflow%' order by rolname"
# -> fixflow_discovery | t | f | t      (LOGIN once a password is configured)
#    fixflow_app       | t | f | f
#    fixflow_readonly  | f | f | f

# 8. Recovery: confirm PITR and run the drill in
#    docs/deployment/backup-and-restore.md before the demo is announced.
```

Then walk the seven journeys from P12-T4 in a browser: sign in, raise a request,
assign, start/log/complete, resolve, read the timeline, and confirm a second
tenant's request is 404.

---

## 10. Dry-run record (2026-12-05)

This environment has no billing accounts for Neon, Upstash, Cloudflare, Resend,
Render, or Vercel, so the provider-side steps are the checklist above. The parts
that could be executed here were, with their outputs:

| Check                                             | Result                                                                                                                                                                                                                                                                        |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Role SQL on real PostgreSQL (Testcontainers)      | `pnpm -C packages/db test database-roles` → **22 passed**; `fixflow_discovery` is `LOGIN BYPASSRLS`, `SELECT` on exactly `organizations`, `work_orders`, `work_order_assignments`, `maintenance_requests`, `sla_instances`; no grant on `users`/`auth_tokens`; writes refused |
| R2 driver against a real S3 server (Adobe S3Mock) | put → exists → get (`hello from the R2 driver`) → presigned GET **200** with the same body → delete → absent                                                                                                                                                                  |
| API/worker env schema                             | `STORAGE_DRIVER=r2` accepted only with all four R2 values; missing values fail with `R2_ACCOUNT_ID is required`                                                                                                                                                               |
| Shared storage tests                              | `pnpm -C packages/shared test` → **19 files / 178 tests**                                                                                                                                                                                                                     |
| `render.yaml`                                     | parses; `runtime: image`, both image URLs, `preDeployCommand`, health check, `sync: false` secrets                                                                                                                                                                            |
| `vercel.json`                                     | parses; `/api/:path*` and `/socket.io/:path*` rewrites, Vite build/output                                                                                                                                                                                                     |
| `render.yaml` schema                              | validated against `https://render.com/schema/render.yaml.json`                                                                                                                                                                                                                |
| Release images                                    | `v0.2.0` ([run 47553247711](https://github.com/AmjadIbrahim1/fixflow/actions/runs/47553247711)) → 3/3 green; `0.2.0` / `0.2` / `sha-49b04ae` resolve for all images; anonymous pulls work; the GHCR API answers `/health/ready` **200** and the published worker starts       |
| Full local suite                                  | `pnpm test` → **165 files / 1327 tests**                                                                                                                                                                                                                                      |

The provider-side outcomes to expect are listed beside each command above. A
clean-account run should not need any step that is not written here.

---

## 11. Known limitations carried out of this task

- **Sentry is wired, not provisioned** — the three SDKs, release tags, request-id
  tags, and the PII scrub are P13-T5; the alert rules and the projects themselves
  are account settings created from `docs/observability.md` §4.
- **Realtime over Vercel** uses polling (see above); the compose profile keeps
  websockets.
- **Sandbox mode** is implemented (P13-T6): `DEMO_MODE=true` exposes
  `POST /api/v1/demo/sandbox`, suppresses outbound mail, applies a per-tenant
  request quota, and purges the tenant six hours later. See
  [`docs/demo.md`](../demo.md). It is **off** in the compose profile and on Render
  until the owner flips the flag.
- **The demo seed creates one organization**, not the two the original P13-T6
  plan asked for.
- Branch protection's five required check names (P12-T5) are a repository
  setting, not a file in this repo.
- **Point-in-time recovery is an account setting.** The restore drill and the
  runbook exist ([backup-and-restore.md](./backup-and-restore.md)); whether Neon
  keeps history long enough is confirmed in the console, not in this repo.
- **Two production advisories are accepted, not fixed** — `drizzle-orm` 0.38.4
  and `zod` 3.x are recorded with their reasons and a 2027-03-31 review date in
  `scripts/security/audit-exceptions.json`. CI blocks any _new_ high or critical
  production advisory; the two upgrades are planned work, not oversights.

---

## 12. What was actually deployed (2026-12-10)

The steps above were executed end to end, so this section records the concrete
outcome rather than another checklist. It is the reference for "what a working
deployment of this commit looks like".

| Layer          | Resource                                                                                               | Note                                                |
| -------------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------- |
| Database       | Neon project `fixflow`, PostgreSQL **18**, `us-east-2`                                                 | 42 tables, roles applied, demo seed loaded          |
| Roles          | `fixflow_app` `LOGIN NOBYPASSRLS`, `fixflow_discovery` `LOGIN BYPASSRLS`, `fixflow_readonly` `NOLOGIN` | read back after migration                           |
| Cache / queues | Upstash Redis `FixFlow` (`rediss://`), eviction disabled (§12.6)                                       | all eight BullMQ queues readable, `totalBacklog 0`  |
| Object storage | Cloudflare R2 bucket `fixflow-uploads` (EEUR), token scoped to that bucket, Object Read & Write        | object keys are `tenants/<tenant-id>/<upload-id>`   |
| API            | Render web service, image `ghcr.io/amjadibrahim1/fixflow-api:0.3.1`                                    | `preDeployCommand` ran all four migration phases    |
| Worker         | Render background worker, image `...-worker:0.3.1`                                                     | `worker started`, sweeps find cross-tenant work     |
| Web            | Vercel, `apps/web/dist`, region `iad1`                                                                 | proxy `/api` and `/socket.io` to the Render host    |
| Email          | `MAIL_DRIVER=none`                                                                                     | no verified sending domain yet; jobs still complete |
| Sentry         | no DSN                                                                                                 | telemetry off, a supported state                    |

### 12.1 The two defects that only a managed PostgreSQL exposes

Both were found by deploying, not by testing, because every local run is
PostgreSQL 16/17 in Docker and the hosted project is 18. Both are fixed, with
regression tests, and both are worth knowing before the next deploy:

1. **`ALTER ROLE … NOSUPERUSER` cannot be sent by a non-superuser.** PostgreSQL
   requires the SUPERUSER attribute merely to _mention_ it, so the statement
   raises `42501` even when the role is already not superuser — which is every
   freshly created role. Neon's project owner is not a superuser, so the first
   `preDeployCommand` failed with `permission denied to alter role`. The demotion
   is now a guarded `DO` block per role: it acts only on a role that really is
   superuser, and still fails closed when it cannot demote one.
2. **`001_uuidv7.sql` replaced a built-in it does not own.** `CREATE OR REPLACE
FUNCTION uuidv7()` is a no-op on 17 and an error on 18, where the function
   lives in `pg_catalog`: `must be owner of function uuidv7`. The backport is now
   created only when the built-in is absent. Nothing calls `public.uuidv7()` by
   name — every column default says `uuidv7()`, which resolves through
   `pg_catalog` first — so the guard changes nothing on 18.

### 12.2 Verification transcript

```text
GET  /health/ready                       200  {"status":"ok","checks":{"database":"ok","redis":"ok"}}
GET  /health/queues                      200  eight queues, totalBacklog 0
POST /api/v1/auth/login (via Vercel)     200  set-cookie: ff_session=…; HttpOnly; Secure; SameSite
GET  /api/v1/auth/me                     200  admin@nile.demo, locale ar, active tenant set
GET  /…/exports/requests.pdf?lang=ar     200  application/pdf, 75 310 B, %PDF-1.4
POST /…/uploads/presign                  201
PUT  /…/uploads/<id>/content             200
POST /…/maintenance-requests/<id>/attachments  201
GET  /…/attachments/<id>/url             200  signed GET on fixflow-uploads.<account>.r2.cloudflarestorage.com
GET  <signed url>                        200  70 B, byte-identical to the upload; object present in the bucket
GET  tenant 1 request as admin@garden…   404  cross-tenant read refused
HEAD / (Vercel origin)                   200  CSP, HSTS, X-Frame-Options, Referrer-Policy, nosniff
worker log                                   worker started · reminder sweep found work
```

### 12.3 Still open before the demo is announced

- A **verified Resend sending domain**, then `MAIL_DRIVER=resend` plus
  `MAIL_FROM` and `RESEND_API_KEY`. Until then the worker sends nothing, which is
  the documented public-demo state.
- A **Sentry DSN** per process (`SENTRY_DSN`, `VITE_SENTRY_DSN` at build time) and
  the two alert rules from [`docs/observability.md`](../observability.md) §4.
- **Neon PITR retention** confirmed in the console, and the restore drill in
  [backup-and-restore.md](./backup-and-restore.md) repeated against the hosted
  project rather than the local cluster.
- **Realtime** from the Vercel origin stays on Socket.IO long-polling; Vercel
  rewrites do not carry WebSocket upgrades (see §8).

### 12.4 The two-tenant demo dataset

The hosted demo carries two additional tenants — `acme-technology-solutions` and
`horizon-creative-agency` — written by a command that is separate from `db:seed` on
purpose. [`docs/demo.md`](../demo.md) §5 is the reference (accounts, mapping,
idempotency, reset); this is the deployment half.

```sh
# against the hosted database, with the same storage the API uses
DATABASE_URL="<neon direct owner url>" \
NODE_ENV=production \
DEMO_SEED_ALLOW_PRODUCTION=true \
STORAGE_DRIVER=r2 R2_ACCOUNT_ID=… R2_ACCESS_KEY_ID=… R2_SECRET_ACCESS_KEY=… R2_BUCKET=fixflow-uploads \
pnpm demo:seed
```

Both guards are load-bearing: `NODE_ENV=production` refuses without the second
variable, and `STORAGE_DRIVER=r2` writes the attachment bytes to the same bucket the
API serves from. Run without a storage driver and the seed **skips** attachments and
says so, rather than writing rows that point at nothing.

What was verified on the hosted stack, after seeding:

```text
GET  /api/v1/auth/me (owner@acme.example.com)      200  activeTenant 019f0001-…-0001
GET  /organizations/<acme>/maintenance-requests    200  25 rows (page size)
GET  /organizations/<horizon>/maintenance-requests 200  25 rows
GET  <acme>/maintenance-requests/<horizon-request> 404
GET  <horizon>/maintenance-requests/<acme-request> 404
GET  <acme>/maintenance-requests/<horizon>/comments 404
GET  /organizations/<acme>/dashboard               200  open 26, overdue 13, critical 5
GET  /organizations/<acme>/me/notifications        200  request_status_changed, sla_breached, request_comment
GET  <horizon lead inbox>                          200  work_order_assigned, work_order_reminder (worker-produced)
GET  <acme attachment url> → signed R2 GET         200  image/png
auditor@acme.example.com: read requests 200, create request 403
worker log                                         reminder sweep found work · targets 45 → 23
```

The reminder rows are not seeded: the deployed worker's sweep discovered the work
orders that were seeded in an unacknowledged state, queued them, and its processor
created the notifications — with `MAIL_DRIVER=none`, so nothing was emailed. That is
the worker demonstrated on demo data rather than described.

### 12.6 Moving Redis to Upstash (one variable, two services)

The demo ran its sessions, rate-limit counters and BullMQ queues on a Render Key Value
instance. Moving to Upstash required **no code change at all**: the product reaches
Redis through ioredis, and Upstash serves the same protocol over TLS, so `REDIS_URL`
became `rediss://default:<password>@<endpoint>:6379` on the API and on the worker.
The REST client was deliberately _not_ added — nothing in this codebase would call
it, and an unused module fails the `knip` gate.

Two settings make that safe rather than hopeful, and both were already right:

- **`maxRetriesPerRequest: null`** on the worker's connection. BullMQ blocks on
  `BZPOPMIN`; a finite retry limit turns a normal block into a thrown error.
- **`enableReadyCheck: false`**, so the client does not wait for a readiness gate
  that a proxied Redis answers differently.

Verified before the switch, against the new endpoint, with a throwaway script:

```text
PING 67 ms · SET/GET/INCR ok · connected in 364 ms
BullMQ: one job added, consumed, completed → {"ok":true,"jobId":"1","echoed":42}
```

Verified after the switch, on the deployed services:

```text
/health/ready   200  {"database":"ok","redis":"ok"}
/health/queues  200  eight queues, totalBacklog 0, failed 0
POST /auth/login 200, then /auth/me 200   # session written to and read from Upstash
worker 11:40:13  worker started, consuming [cleanup, email, notifications, reminders, exports]
worker 11:40:16  reminder sweep found work · targets 35, queued 35
```

That last pair is the one that matters: three seconds after boot the sweep read
PostgreSQL, enqueued thirty-five jobs into Upstash, and the processor consumed them —
so the queue path is proven, not assumed.

**What to watch.** Upstash bills per command on pay-as-you-go and BullMQ polls
continuously, so the command counter is the number to check, and Upstash recommends a
Fixed plan for queue workloads. Eviction must stay disabled: `CONFIG` is not exposed on
Upstash, so that setting is verified in the console, not from the connection.

### 12.5 Demo mode, and the banner that explains it (P15)

`DEMO_MODE=true` is **on** for both services, and it is what makes the public demo
usable rather than merely deployed. With it off — which is how the deployment first
ran — registration answered `201 {"requiresEmailVerification": true}`, queued a
verification message, and the worker dropped it because `MAIL_DRIVER=none`. The
account existed and could never be signed in to: the exact "signup is broken" a
visitor would report.

What the flag changes:

| Effect                                                                            | Why it matters on a demo                                      |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| The account is created **already verified** and no verification message is queued | a stranger with no mailbox can finish                         |
| The in-process email and notification queues are disabled                         | a demo sends nothing even if `MAIL_DRIVER` were misconfigured |
| `/api/v1/demo/sandbox` and the OpenAPI docs become available                      | the sandbox tenant per visitor, and a readable API surface    |

Verified against the hosted API after the change:

```text
POST /api/v1/auth/register   201  {"requiresEmailVerification": false}
POST /api/v1/auth/login      200  (immediately, with no email)
GET  /api/v1/demo/status     200  {"demoMode": true}
```

A real signup was then driven from a browser: `/register` showed the demo note, the
form submitted, the app went to `/login?created=1` — never to the "check your inbox"
screen — and signing in landed on `/join`, where a new account creates its own
workspace. The probe account was deleted afterwards, so the demo still holds exactly
its two seeded tenants plus the original pair.

**The banner.** `DemoBanner` is mounted in `root-layout`, so it appears on the landing
page, every authentication screen and inside the workspace. It renders only when
`GET /demo/status` answers `demoMode: true` — never from a build-time flag, which
would announce a limitation on a customer's workspace the moment the two drifted. It
is dismissed for the session (`sessionStorage`), mirrored by logical CSS properties
so Arabic needs no second component, and its copy lives in `demo.banner.*` in both
locales.
