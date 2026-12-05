# syntax=docker/dockerfile:1.7
#
# Production image for `@fixflow/web` (P13-T1).
#
#   docker build -f infrastructure/docker/web.Dockerfile -t fixflow-web .
#
# The web app is a static SPA that calls `/api` and `/socket.io` on its own
# origin. The runtime is an unprivileged nginx that serves the built files and
# proxies those two locations to the API. `API_UPSTREAM` is substituted at
# container start, so one image works in compose (`http://api:4000`) and behind
# a platform router without a rebuild.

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

# `...` builds the workspace dependencies (`@fixflow/shared`,
# `@fixflow/contracts`) before Vite compiles against their `dist`.
RUN pnpm --filter @fixflow/web... build

# ---------------------------------------------------------------------------
# Runtime stage
# ---------------------------------------------------------------------------
FROM nginx:1.29-alpine AS runtime

# Full template config, not a conf.d snippet: running as a non-root user means
# nginx cannot write a pid or temp files under /var, so every path is /tmp.
COPY infrastructure/docker/nginx.conf.template /etc/nginx/nginx.conf.template
COPY infrastructure/docker/web-entrypoint.sh /usr/local/bin/web-entrypoint.sh
COPY --from=build /repo/apps/web/dist /usr/share/nginx/html

RUN chmod +x /usr/local/bin/web-entrypoint.sh \
    && chown -R nginx:nginx /usr/share/nginx/html

# The compose service name. Override with `-e API_UPSTREAM=https://api.example`.
ENV API_UPSTREAM=http://api:4000 \
    DNS_RESOLVER=127.0.0.11

# nginx's own `nginx` user (uid 101): an unprivileged port and no root process.
USER nginx

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD wget -q -O /dev/null http://127.0.0.1:8080/ || exit 1

ENTRYPOINT ["/usr/local/bin/web-entrypoint.sh"]
