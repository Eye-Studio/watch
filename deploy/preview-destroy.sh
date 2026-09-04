#!/bin/sh
set -eu

slug=${1:-}
case "$slug" in ''|*[!a-z0-9-]*) echo "invalid preview slug" >&2; exit 2;; esac
nginx_dir=${WATCH_PREVIEW_NGINX_DIR:-/var/www/watch/previews/nginx}
prod_compose_dir=${WATCH_PROD_COMPOSE_DIR:-/var/www/watch}
rm -f "$nginx_dir/$slug.conf"
cd "$prod_compose_dir"
docker compose exec -T nginx nginx -t
docker compose exec -T nginx nginx -s reload
docker compose -p "watch-preview-$slug" -f preview-compose.yml down --volumes --remove-orphans
