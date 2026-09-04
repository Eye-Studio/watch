#!/bin/sh
set -eu

slug=${1:-}
workspace=${2:-}
case "$slug" in ''|*[!a-z0-9-]*) echo "invalid preview slug" >&2; exit 2;; esac
[ -d "$workspace" ] || { echo "workspace not found" >&2; exit 2; }

deploy_dir="$workspace/deploy"
base_path="/version/$slug/"
project="watch-preview-$slug"
backend_alias="preview-$slug-backend"
frontend_alias="preview-$slug-frontend"
public_url="https://watch.net.ru/version/$slug"
nginx_dir=${WATCH_PREVIEW_NGINX_DIR:-/opt/watch/deploy/previews/nginx}
prod_compose_dir=${WATCH_PROD_COMPOSE_DIR:-/opt/watch/deploy}

mkdir -p "$nginx_dir"
docker network inspect watch-previews >/dev/null 2>&1 || docker network create watch-previews >/dev/null

PREVIEW_BASE_PATH="$base_path" \
PREVIEW_PUBLIC_URL="$public_url" \
PREVIEW_BACKEND_ALIAS="$backend_alias" \
PREVIEW_FRONTEND_ALIAS="$frontend_alias" \
docker compose --env-file "$prod_compose_dir/.env" -p "$project" -f "$deploy_dir/preview-compose.yml" up -d --build --remove-orphans

tmp_conf=$(mktemp "$nginx_dir/.${slug}.XXXXXX")
trap 'rm -f "$tmp_conf"' EXIT
cat >"$tmp_conf" <<EOF
location ^~ ${base_path}api/ {
  proxy_pass http://${backend_alias}:3000/api/;
  proxy_http_version 1.1;
  proxy_set_header Host \$host;
  proxy_set_header X-Forwarded-Proto \$scheme;
}
location ^~ ${base_path}auth/ {
  proxy_pass http://${backend_alias}:3000/auth/;
  proxy_http_version 1.1;
  proxy_set_header Host \$host;
  proxy_set_header X-Forwarded-Proto \$scheme;
}
location ^~ ${base_path}socket.io/ {
  proxy_pass http://${backend_alias}:3000/socket.io/;
  proxy_http_version 1.1;
  proxy_set_header Upgrade \$http_upgrade;
  proxy_set_header Connection "upgrade";
  proxy_set_header Host \$host;
}
location ^~ ${base_path} {
  proxy_pass http://${frontend_alias}:80/;
  proxy_http_version 1.1;
  proxy_set_header Host \$host;
  proxy_set_header X-Forwarded-Proto \$scheme;
}
EOF
mv "$tmp_conf" "$nginx_dir/$slug.conf"
trap - EXIT
cd "$prod_compose_dir"
docker compose exec -T nginx nginx -t
docker compose exec -T nginx nginx -s reload
