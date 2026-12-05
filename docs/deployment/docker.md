# Production images (P13-T1)

The three runnable services are built as separate, multi-stage images from the
repository root. The context is the root because each image is a pruned
`pnpm deploy` of the app **and** its workspace dependencies
(`@fixflow/db`, `@fixflow/shared`, `@fixflow/contracts`).

| Image            | Dockerfile                                | Runtime                                                   | Pulled size (2026-12-05) | On disk |
| ---------------- | ----------------------------------------- | --------------------------------------------------------- | ------------------------ | ------- |
| `fixflow-api`    | `infrastructure/docker/api.Dockerfile`    | `node:22.15.0-bookworm-slim`, `node` (uid 1000), Chromium | **366.3 MiB**            | 1.51 GB |
| `fixflow-worker` | `infrastructure/docker/worker.Dockerfile` | `node:22.15.0-bookworm-slim`, `node` (uid 1000)           | **101.0 MiB**            | 496 MB  |
| `fixflow-web`    | `infrastructure/docker/web.Dockerfile`    | `nginx:1.29-alpine`, `nginx` (uid 101), port 8080         | **30.4 MiB**             | 118 MB  |

Two numbers, on purpose. **Pulled size** is `docker image inspect --format '{{.Size}}'`
(what a registry transfers, the `CONTENT SIZE` column of `docker image ls --tree`);
**on disk** is the uncompressed `docker images` figure. The plan's "~250 MB for
api/worker" is only coherent as the pulled-size number: the Debian slim Node base
alone is 323 MB on disk, so no image on this base can be under 250 MB uncompressed.

On pulled size, worker (101.0 MiB) and web (30.4 MiB) are under it. The API is not,
and the reason is a product requirement rather than a build mistake: PDF reports
and invoices are rendered by a real headless Chromium with Arabic-capable Noto
fonts (`apps/api/src/lib/pdf-browser.ts`, `.env.example`'s `PDF_BROWSER_PATH`
note). That package set alone is ~700 MB installed and ~200 MiB compressed. A
browser-free API image would be ~180 MiB pulled and every PDF route would answer
`503 PDF_UNAVAILABLE`; that is a different product decision and is not what this
task shipped.

## Build

```sh
docker build -f infrastructure/docker/api.Dockerfile    -t fixflow-api:local    .
docker build -f infrastructure/docker/worker.Dockerfile -t fixflow-worker:local .
docker build -f infrastructure/docker/web.Dockerfile    -t fixflow-web:local    .
```

BuildKit is assumed (the images use `# syntax=docker/dockerfile:1.7` and
`--chown`). `.dockerignore` keeps `node_modules`, build output, `.env*`, local
state, tests, and docs out of the context.

What each build does:

1. `pnpm install --frozen-lockfile` with corepack-pinned `pnpm@10.34.9`.
2. Builds the app and its workspace dependencies in topological order
   (`pnpm --filter @fixflow/<app>... build`).
3. `pnpm deploy --prod --legacy` into `/deploy`: production dependencies only,
   workspace packages copied by value (no symlinks back into the workspace).
4. Removes `src`, `test`, `scripts`, `coverage`, ESLint/Vitest config, and
   `tsbuildinfo` from the deployed tree. The API runtime is then 2.9 MB of
   `dist` plus 106 MB of production `node_modules`.
5. Runs as an unprivileged user, with `tini` as PID 1 for the Node services.

## Run the API against the compose services

```sh
docker network create fixflow_default 2>/dev/null || true   # compose creates it
docker run --rm --network fixflow_default -p 4000:4000 \
  -e NODE_ENV=production \
  -e DATABASE_URL='postgresql://fixflow_owner:fixflow_dev_password@postgres:5432/fixflow' \
  -e DATABASE_URL_APP='postgresql://fixflow_app:fixflow_dev_password@postgres:5432/fixflow' \
  -e REDIS_URL='redis://redis:6379' \
  -e SESSION_SECRET="$(openssl rand -base64 48)" \
  -e API_PUBLIC_URL='http://127.0.0.1:4000' \
  -e WEB_PUBLIC_URL='http://127.0.0.1:5173' \
  -e CORS_ORIGINS='http://127.0.0.1:5173' \
  fixflow-api:local

curl -fsS http://127.0.0.1:4000/health/ready
# {"status":"ok","checks":{"database":"ok","redis":"ok"}}
```

Required environment: `DATABASE_URL`, `DATABASE_URL_APP`, `REDIS_URL`,
`SESSION_SECRET` (32+ characters, not a published placeholder). The image sets
only non-secret defaults (`NODE_ENV`, `API_PORT`, `STORAGE_LOCAL_DIR`,
`PDF_BROWSER_PATH`, `PDF_MAX_CONCURRENCY`); there is no `.env` inside it.

`/health/ready` is also the Docker `HEALTHCHECK`, so a Postgres or Redis outage
marks the container unhealthy instead of keeping traffic pointed at it.

## Web

The web image serves the Vite build and proxies `/api/` and `/socket.io/` to the
API on the same origin (the session cookie is `SameSite=Lax`). The API origin is
substituted into nginx's configuration at container start:

```sh
docker run --rm -p 8080:8080 \
  -e API_UPSTREAM='http://api:4000' \
  fixflow-web:local
```

`API_UPSTREAM` defaults to `http://api:4000`; `DNS_RESOLVER` defaults to
`127.0.0.11` (Docker's embedded DNS). nginx resolves the API per request, not
only at startup, so the container boots before the API and follows a restarted
API container to its new address. When the API is unreachable the shell is still
served and `/api/...` answers `502`, rather than the whole web container
crashing.

When the web container is the public entry point, set `TRUST_PROXY_HOPS=1` on the
API so Express trusts exactly the one proxy in front of it and the login limiter
keys on the real client address.

## Migrations are a release command

The image carries the migration runner and its assets
(`node_modules/@fixflow/db/{dist,drizzle,sql}`), so a deploy can run them **once**
before starting the new version — never at boot:

```sh
docker run --rm --network fixflow_default \
  -e DATABASE_URL='postgresql://fixflow_owner:...@postgres:5432/fixflow' \
  -e APP_ROLE_PASSWORD='...' \
  fixflow-api:local node node_modules/@fixflow/db/dist/migrate.js
```

`NODE_ENV=production` refuses the development `APP_ROLE_PASSWORD`; supply the
real one from the platform's secret store. The command is idempotent (roles,
bootstrap `sql/`, then Drizzle migrations recorded in the journal).

## Verification performed (2026-12-05)

| Check                                                       | Result                                                                                                                                                     |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docker build` api / worker / web                           | all three exit 0                                                                                                                                           |
| `docker run` api on `fixflow_default` → `GET /health/ready` | **200** `{"status":"ok","checks":{"database":"ok","redis":"ok"}}`                                                                                          |
| Docker healthcheck                                          | `healthy`                                                                                                                                                  |
| Process identity                                            | API and worker `uid=1000(node)`; web `uid=101(nginx)`                                                                                                      |
| API graceful stop (`docker stop`)                           | 0.9 s, `shutdown complete`, exit **0**                                                                                                                     |
| Worker graceful stop (`docker stop`)                        | 0.6 s, `drained: 5`, `shutdown complete`, exit **0**                                                                                                       |
| Worker consumes real queues                                 | started, swept reminders, completed notification/email/export jobs against compose Postgres/Redis/Mailpit                                                  |
| Login through the image                                     | `POST /api/v1/auth/login` → **200** with demo credentials                                                                                                  |
| Authenticated read                                          | `GET /api/v1/auth/me` with the session cookie → **200**                                                                                                    |
| Chromium PDF through the app                                | `GET /organizations/<id>/exports/requests.pdf?lang=ar` → **200**, 2-page PDF (109,802 bytes); extracted text contains 236 Arabic characters (`pdfjs-dist`) |
| Web static + SPA                                            | `/` and `/app/requests/abc` → **200**, hashed asset **200** with `immutable`, security headers present                                                     |
| Web → API proxy                                             | `/api/v1/auth/me` unauthenticated → **401 JSON** from the API                                                                                              |
| Web with API down                                           | container stays up, `/` **200**, `/api/...` **502**                                                                                                        |
| No baked secrets                                            | image `Config.Env` holds no secret; no `.env*` under `/app`                                                                                                |
| Pruned runtime                                              | `/app` contains only `dist`, `node_modules`, `package.json`, `uploads`; no `src`, `test`, or `coverage`                                                    |
| Migration release command                                   | exit 0 inside the image; roles, bootstrap SQL, and Drizzle migrations applied                                                                              |

Not in this task: the production compose profile (P13-T2), image publishing to
GHCR (P13-T3), platform deployment config (P13-T4), and observability (P13-T5).
