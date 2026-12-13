#!/usr/bin/env bash
set -euo pipefail
umask 077

# Coolify's Compose v5 delegates builds to Bake. Grant the host networking
# requested by this VPS explicitly, and build sequentially within its RAM limit.
bake_dir=$(mktemp -d)
bake_file="$bake_dir/build.json"
trap 'rm -f "$bake_file"; rmdir "$bake_dir"' EXIT
compose_args=(-f "${1:-docker-compose.build.yml}" --project-directory "$PWD")
if [[ -f /artifacts/build-time.env ]]; then
  compose_args+=(--env-file /artifacts/build-time.env)
fi
# Only services with a build context belong here. Optional arguments select
# specific targets for a smoke build using another Compose file.
build_targets=(postgres migrate supabase-gateway edge youtube-adapter minio storage-init web worker hyperframes-worker hyperframes-renderer)
if [[ $# -gt 1 ]]; then
  build_targets=("${@:2}")
fi
# Export only the build definition. Coolify adds a runtime env_file reference
# before creating that file, so resolving the full runtime config would fail.
docker compose "${compose_args[@]}" build --print "${build_targets[@]}" > "$bake_file"
[[ -s "$bake_file" ]]
for build_target in "${build_targets[@]}"; do
  build_args=(--allow=network.host --allow="fs.read=$PWD"
    --set "$build_target.network=host")
  if [[ "$build_target" == web ]]; then
    # The VPS's IPv6 path to npm stalls. Resolve a fresh IPv4 address for this
    # build only; Bun still verifies TLS and the frozen lockfile's checksums.
    npm_registry_ipv4=$(getent ahostsv4 registry.npmjs.org | awk 'NR == 1 {print $1}')
    [[ -n "$npm_registry_ipv4" ]] || { echo 'Cannot resolve npm IPv4 address' >&2; exit 1; }
    build_args+=(--set "$build_target.extra-hosts.registry.npmjs.org=$npm_registry_ipv4")
  fi
  docker buildx bake "${build_args[@]}" -f "$bake_file" "$build_target"
done
