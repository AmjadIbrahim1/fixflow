#!/bin/sh
# Entrypoint for the production web image (P13-T1).
#
# nginx does not read environment variables in its configuration, so the one
# value that differs per deployment (the API origin) is substituted once, into
# /tmp, and nginx is started with that file. The container runs as the
# unprivileged `nginx` user; nothing here writes outside /tmp.
set -eu

API_UPSTREAM="${API_UPSTREAM:-http://api:4000}"
# Docker's embedded DNS. Override when the container is not on a user-defined
# Docker network (for example a plain `docker run` with a host-gateway route).
DNS_RESOLVER="${DNS_RESOLVER:-127.0.0.11}"
export API_UPSTREAM DNS_RESOLVER

case "${API_UPSTREAM}" in
    http://* | https://*) ;;
    *)
        echo "web-entrypoint: API_UPSTREAM must start with http:// or https:// (got '${API_UPSTREAM}')" >&2
        exit 1
        ;;
esac

envsubst '${API_UPSTREAM} ${DNS_RESOLVER}' < /etc/nginx/nginx.conf.template > /tmp/nginx.conf

exec nginx -c /tmp/nginx.conf -g 'daemon off;'
