# syntax=docker/dockerfile:1.7
#
# Production image for `@fixflow/worker` (P13-T1).
#
#   docker build -f infrastructure/docker/worker.Dockerfile -t fixflow-worker .
#
# The worker consumes BullMQ queues and runs the SLA / reminder / preventive
# sweeps. It has no HTTP server and no browser: it does not render PDFs, so it
# stays small. It does write stored exports, hence the uploads directory.

ARG NODE_VERSION=22.15.0
ARG DEBIAN_RELEASE=bookworm

# ---------------------------------------------------------------------------
# Build stage
# ---------------------------------------------------------------------------
FROM node:${NODE_VERSION}-${DEBIAN_RELEASE}-slim AS build

ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    HUSKY=0 \
    CI=true

RUN corepack enable && corepack prepare pnpm@10.34.9 --activate

WORKDIR /repo

COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
COPY packages/config/package.json packages/config/
COPY packages/contracts/package.json packages/contracts/
COPY packages/db/package.json packages/db/
COPY packages/shared/package.json packages/shared/

RUN pnpm install --frozen-lockfile

COPY . .

RUN pnpm --filter @fixflow/worker... build

RUN pnpm --filter @fixflow/worker deploy --prod --legacy /deploy \
    && rm -rf \
        /deploy/src \
        /deploy/test \
        /deploy/scripts \
        /deploy/coverage \
        /deploy/eslint.config.mjs \
        /deploy/vitest.config.ts \
        /deploy/tsconfig.json \
        /deploy/tsconfig.build.json \
        /deploy/*.tsbuildinfo

# ---------------------------------------------------------------------------
# Runtime stage
# ---------------------------------------------------------------------------
FROM node:${NODE_VERSION}-${DEBIAN_RELEASE}-slim AS runtime

# Signals must reach Node so the worker's queue drain and its 30-second hard
# deadline actually run on `docker stop`.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        tini \
        ca-certificates \
    && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    STORAGE_LOCAL_DIR=/app/uploads

WORKDIR /app

COPY --from=build --chown=node:node /deploy ./
RUN mkdir -p /app/uploads && chown -R node:node /app/uploads

USER node

# No HEALTHCHECK: this process exposes no port and no health endpoint. A
# container-level probe would only assert that PID 1 exists, which Docker
# already does; queue depth is observed from Redis/BullMQ, not from the image.

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/main.js"]
