#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname -- "${BASH_SOURCE[0]}")/.."
env_file=/etc/klipmatic-dev/compose.env
registry=ghcr.io/raihan-rizky/klipmatic/web

exec 9>/etc/klipmatic-dev/deploy.lock
flock 9
revision="$(git rev-parse HEAD)"
[[ "$(git branch --show-current)" == dev ]]
[[ "$revision" =~ ^[0-9a-f]{40}$ ]]
previous="$(sed -n 's/^DEV_WEB_REVISION=//p' "$env_file")"

export DEV_WEB_REVISION="$revision"
compose=(docker compose -p klipmatic-dev --env-file "$env_file"
  -f docker-compose.production.yml -f deploy/docker-compose.dev-web.yml)

check_web() {
  curl --fail --silent --show-error --retry 5 --retry-all-errors --retry-delay 2 \
    --max-time 10 -H 'Host: klipmatic-dev.abyte.my.id' http://127.0.0.1:13080/api/health &&
    printf '\n'
}

redeploy() {
  "${compose[@]}" up -d --no-build --pull never --wait --wait-timeout 180 &&
    "${compose[@]}" restart edge &&
    check_web
}

image="$registry:dev-$revision"
"${compose[@]}" config --quiet
"${compose[@]}" pull --policy missing
test "$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image")" = "$revision"

if ! redeploy; then
  if [[ "$previous" =~ ^[0-9a-f]{40}$ && "$previous" != "$revision" ]]; then
    echo "Restoring dev web revision $previous."
    export DEV_WEB_REVISION="$previous"
    redeploy
  fi
  exit 1
fi

if [[ -n "$previous" ]]; then
  sed -i "s/^DEV_WEB_REVISION=.*/DEV_WEB_REVISION=$revision/" "$env_file"
else
  printf '\nDEV_WEB_REVISION=%s\n' "$revision" >>"$env_file"
fi

if [[ "$previous" =~ ^[0-9a-f]{40}$ && "$previous" != "$revision" ]]; then
  old_image="$registry:dev-$previous"
  if docker image inspect "$old_image" >/dev/null 2>&1; then
    docker image rm --no-prune "$old_image"
  fi
fi
