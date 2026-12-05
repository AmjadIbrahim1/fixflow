# syntax=docker/dockerfile:1.7
#
# Production image for `@fixflow/api` (P13-T1).
#
# The build context is the repository root: the runtime is not "the api folder
# plus node_modules", it is a `pnpm deploy` of the api and every workspace
# package it imports, with dev dependencies pruned.
#
#   docker build -f infrastructure/docker/api.Dockerfile -t fixflow-api .
#
# The image deliberately installs Chromium and Noto fonts. PDF reports and
# invoices are rendered by a real browser (`apps/api/src/lib/pdf-browser.ts`),
# and a container without an Arabic font prints boxes instead of Arabic text.
# That makes this image larger than the worker; see docs/deployment/docker.md
# for the measured size and the trade-off.

ARG NODE_VERSION=22.15.0
ARG DEBIAN_RELEASE=bookworm

# ---------------------------------------------------------------------------
# Build stage: install, compile, deploy.
# ---------------------------------------------------------------------------
FROM node:${NODE_VERSION}-${DEBIAN_RELEASE}-slim AS build

ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    # pnpm deploy runs the workspace `prepare` hook; husky is meaningless in an
    # image and must not try to install git hooks.
    HUSKY=0 \
    CI=true

RUN corepack enable && corepack prepare pnpm@10.34.9 --activate

WORKDIR /repo

# Manifests first so a lockfile-only change does not reinstall source-level
# dependencies. Every workspace project is copied because pnpm resolves the
# workspace graph from `pnpm-workspace.yaml`, not from the app alone.
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
COPY packages/config/package.json packages/config/
COPY packages/contracts/package.json packages/contracts/
COPY packages/db/package.json packages/db/
COPY packages/shared/package.json packages/shared/

RUN pnpm install --frozen-lockfile

# Source after the dependency layer. `.dockerignore` keeps node_modules, dist,
# local state, docs, and secrets out of the context.
COPY . .

# Build the api and its workspace dependencies in topological order. The apps
# import `@fixflow/*` through compiled `dist`, so the packages must exist first.
RUN pnpm --filter @fixflow/api... build

# A pruned, self-contained runtime directory: production dependencies only,
# workspace packages copied in by value (not symlinked back into the workspace).
RUN pnpm --filter @fixflow/api deploy --prod --legacy /deploy \
    # Legacy deploy copies the app's whole directory; tests, source, coverage and
    # tsbuildinfo are not part of a runtime image.
    && rm -rf \
        /deploy/src \
        /deploy/test \
        /deploy/scripts \
        /deploy/coverage \
        /deploy/eslint.config.mjs \
        /deploy/vitest.config.ts \
        /deploy/openapi.json \
        /deploy/tsconfig.json \
        /deploy/tsconfig.build.json \
        /deploy/*.tsbuildinfo

# ---------------------------------------------------------------------------
# Runtime stage
# ---------------------------------------------------------------------------
FROM node:${NODE_VERSION}-${DEBIAN_RELEASE}-slim AS runtime

# `tini` is PID 1 so SIGTERM reaches Node and the API's graceful shutdown runs;
# without it a `docker stop` waits for the orchestrator's kill timeout.
# `chromium` + `fonts-noto-core` are the PDF renderer: Chromium's Arabic shaping
# needs a font that actually contains Arabic glyphs.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        tini \
        chromium \
        fonts-noto-core \
        ca-certificates \
    && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    API_PORT=4000 \
    STORAGE_LOCAL_DIR=/app/uploads \
    PDF_BROWSER_PATH=/usr/bin/chromium \
    PDF_MAX_CONCURRENCY=2

WORKDIR /app

# `--chown=node:node` matters: the process runs as the unprivileged `node` user
# and must be able to read the deployed tree and write uploads/exports.
COPY --from=build --chown=node:node /deploy ./
RUN mkdir -p /app/uploads && chown -R node:node /app/uploads

USER node

EXPOSE 4000

# Readiness, not liveness: Postgres and Redis are what make the process able to
# serve traffic. Uses Node's built-in fetch so the probe adds no package.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:' + (process.env.API_PORT || '4000') + '/health/ready').then((response) => process.exit(response.ok ? 0 : 1)).catch(() => process.exit(1))"

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/server.js"]
