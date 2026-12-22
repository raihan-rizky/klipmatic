#!/usr/bin/env bash
set -euo pipefail

baseline=${1:-}
[[ "$baseline" =~ ^[0-9a-f]{40}$ ]] || { echo 'Pass a verified baseline commit SHA.' >&2; exit 2; }
candidate=$(git rev-parse HEAD)
workspace=$(mktemp -d)
trap 'rm -rf -- "$workspace"' EXIT
# The previous release's Dockerfile, runner, and SQL come from the same commit.
git archive "$baseline" packages/db | tar -x -C "$workspace"
baseline_image="klipmatic-ci-migrate:$baseline-baseline"
candidate_image="klipmatic-ci-migrate:$candidate"
docker build -f "$workspace/packages/db/Dockerfile.production" -t "$baseline_image" "$workspace/packages/db"
docker build -f packages/db/Dockerfile.production -t "$candidate_image" packages/db
bun run packages/db/test/verify-migrations.ts "$baseline_image" "$candidate_image"
