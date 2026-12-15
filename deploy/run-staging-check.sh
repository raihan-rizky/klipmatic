#!/usr/bin/env bash
set -euo pipefail
umask 077

if [[ $# != 3 || ! $1 =~ ^[0-9a-f]{40}$ || ! $2 =~ ^klipmatic-stage-[a-z0-9][a-z0-9-]{0,32}$ || ! -f $3 ]]; then
  printf 'Usage: %s SHA klipmatic-stage-NAME ENV_FILE\n' "$0" >&2
  exit 2
fi

revision=$1
project=$2
env_file=$(realpath "$3")
cd "$(dirname "$0")/.."
work=$(realpath "$(mktemp -d "${TMPDIR:-/tmp}/klipmatic-stage.XXXXXX")")
compose=(docker compose --project-name "$project" --env-file "$env_file"
  -f docker-compose.production.yml -f deploy/docker-compose.staging.yml)
launched=false
stage=setup

finish() {
  local code=$?
  trap - EXIT
  if $launched; then
    "${compose[@]}" down --timeout 15 --volumes --remove-orphans >&2 || code=1
  fi
  if [[ -s "$work/report.json" && $code == 0 ]]; then
    cat "$work/report.json"
  else
    python3 - "$revision" "$stage" "$work" <<'PY'
import json
import sys
from pathlib import Path

revision, stage, directory = sys.argv[1:]
root = Path(directory)
report_file = root / "report.json"
report = json.loads(report_file.read_text()) if report_file.exists() and report_file.stat().st_size else {}
report.update(revision=revision, status="failed", stage=stage)
report.setdefault("images", {})
report.setdefault("smoke", None)
print(json.dumps(report))
PY
  fi
  rm -rf -- "$work"
  exit "$code"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

lock_dir="${XDG_RUNTIME_DIR:-${TMPDIR:-/tmp}}/klipmatic-stage-locks-$UID"
mkdir -m 700 -p "$lock_dir"
exec 9>"$lock_dir/$project.lock"
flock -n 9

containers=$(docker ps -aq --filter "label=com.docker.compose.project=$project")
volumes=$(docker volume ls -q --filter "label=com.docker.compose.project=$project")
networks=$(docker network ls -q --filter "label=com.docker.compose.project=$project")
if [[ -n "$containers$volumes$networks" ]]; then
  printf 'Staging project already has Docker resources: %s\n' "$project" >&2
  exit 1
fi

# The source preflight checks the format and the file mode. No source job is queued.
export IMAGE_TAG="$revision" COMPOSE_PROJECT_NAME="$project"
export CLIPROXY_SESSION_CONFIG_HOST_PATH="$work/source.json"
export HYPERFRAMES_9ROUTER_ENV_FILE="$work/router.env"
export APP_URL=http://edge SUPABASE_PUBLIC_URL=http://supabase-gateway R2_PUBLIC_ENDPOINT=http://minio:9000
export HTTP_PROXY='' HTTPS_PROXY='' NO_PROXY='*' LLM_API_KEY='' LLM_BASE_URL='' LLM_MODEL=''
export HYPERFRAMES_ENABLED=true HYPERFRAMES_RENDERER_URLS=''
touch "$HYPERFRAMES_9ROUTER_ENV_FILE"

staging_env=(POSTGRES_PASSWORD MINIO_SECRET_KEY JWT_SECRET BYOK_MASTER_KEY REALTIME_DB_ENC_KEY
  REALTIME_SECRET_KEY_BASE REALTIME_RELEASE_COOKIE RELEASE_SMOKE_OWNER_ID SUPABASE_ANON_KEY)
read -r "${staging_env[@]}" < <(python3 - "$CLIPROXY_SESSION_CONFIG_HOST_PATH" <<'PY'
import base64
import hashlib
import hmac
import json
import secrets
import sys
import time
from pathlib import Path
from uuid import uuid4

def jwt_part(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=")

jwt_secret = secrets.token_hex(32)
header = jwt_part(b'{"alg":"HS256","typ":"JWT"}')
payload = jwt_part(json.dumps({"iss": "supabase", "role": "anon", "exp": int(time.time()) + 86400}).encode())
unsigned = b".".join((header, payload))
signature = jwt_part(hmac.digest(jwt_secret.encode(), unsigned, hashlib.sha256))
Path(sys.argv[1]).write_text(json.dumps({
    "host": "127.0.0.1", "port": 9, "usernameTemplate": "offline-{session}",
    "password": secrets.token_hex(12), "ttlSeconds": 120, "fingerprintKey": secrets.token_hex(32),
    "egressUrl": "http://127.0.0.1:9/",
}))
print(secrets.token_hex(24), secrets.token_hex(24), jwt_secret, base64.b64encode(secrets.token_bytes(32)).decode(),
      secrets.token_hex(8), secrets.token_hex(32), secrets.token_hex(16), uuid4(),
      b".".join((unsigned, signature)).decode())
PY
)
export "${staging_env[@]}"
export MINIO_ACCESS_KEY=klipmatic-stage

active_services=$("${compose[@]}" config --services)
for renderer in hyperframes-renderer hyperframes-renderer-2 hyperframes-renderer-3; do
  if grep -Fxq "$renderer" <<< "$active_services"; then
    HYPERFRAMES_RENDERER_URLS+="${HYPERFRAMES_RENDERER_URLS:+,}http://$renderer:9020"
  fi
done
if [[ -z "$HYPERFRAMES_RENDERER_URLS" ]]; then
  printf 'The staging renderer is missing from the resolved Compose services\n' >&2
  exit 1
fi

stage=isolation
"${compose[@]}" config --format json > "$work/compose.json"
python3 - "$work/compose.json" "$project" "$work" <<'PY'
import json
import sys
from pathlib import Path

path, project, work = sys.argv[1:]
config = json.loads(Path(path).read_text())
for service in config["services"].values():
    if service.get("ports"):
        sys.exit("Staging services must have zero published ports")
    for mount in service.get("volumes", []):
        if mount["type"] == "bind" and Path(mount["source"]).parent != Path(work):
            sys.exit("Staging bind is outside its private directory")
for resource in (*config["networks"].values(), *config["volumes"].values()):
    if resource.get("external") or not resource["name"].startswith(project + "_"):
        sys.exit("Staging network or volume is not project scoped")
PY

stage=images
"${compose[@]}" pull --quiet >&2

stage=worker_preflight
worker_image=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["services"]["worker"]["image"])' "$work/compose.json")
# The worker has no DAC_OVERRIDE. Give container root ownership while preserving mode 0600.
own_binds=(docker run --rm --network none --read-only --user 0:0 --cap-drop ALL --cap-add CHOWN
  --security-opt no-new-privileges --pull never
  --mount "type=bind,source=$CLIPROXY_SESSION_CONFIG_HOST_PATH,target=/source.json"
  --mount "type=bind,source=$HYPERFRAMES_9ROUTER_ENV_FILE,target=/router.env"
  --entrypoint chown "$worker_image" 0:0 /source.json /router.env)
timeout --kill-after=5s 45s "${own_binds[@]}" >&2
launched=true
preflight=("${compose[@]}" run --rm --no-deps --pull never --entrypoint uv worker
  run --no-sync python -c 'from app.source_runtime import validate_source_runtime; validate_source_runtime(check_capacity=False)')
timeout --kill-after=5s 310s "${preflight[@]}" >&2

stage=startup
"${compose[@]}" up -d --wait --wait-timeout 300 --no-build --pull never >&2

stage=identity
python3 - "$revision" "$work/compose.json" "${compose[@]}" > "$work/images.json" <<'PY'
import json
import subprocess
import sys
from pathlib import Path

revision, path, *compose = sys.argv[1:]
services = json.loads(Path(path).read_text())["services"]
images = {}
for name, service in services.items():
    ref = service["image"]
    container = subprocess.check_output(compose + ["ps", "--all", "--quiet", name], text=True, timeout=20).strip()
    info = json.loads(subprocess.check_output(["docker", "inspect", "--type", "container", container],
                                             text=True, timeout=20))[0]
    state = info["State"]
    if name in {"migrate", "storage-init"}:
        if state["Status"] != "exited" or state["ExitCode"] != 0:
            sys.exit(f"{name} did not complete successfully")
    elif not state["Running"]:
        sys.exit(f"{name} is not running")
    if ref.startswith("ghcr.io/raihan-rizky/klipmatic/"):
        image = json.loads(subprocess.check_output(["docker", "image", "inspect", ref], text=True, timeout=20))[0]
        if (ref.rsplit(":", 1)[-1] != revision or image["Id"] != info["Image"] or
                (image["Config"].get("Labels") or {}).get("org.opencontainers.image.revision") != revision):
            sys.exit(f"{name} is not running the requested revision")
        digest = next((value for value in image["RepoDigests"] if value.startswith(ref.rsplit(":", 1)[0] + "@")), None)
        if not digest:
            sys.exit(f"{name} lacks a registry digest")
        images[name] = {"image": ref, "id": image["Id"], "digest": digest}
print(json.dumps(images))
PY

stage=owner
psql=("${compose[@]}" exec -T postgres psql -U postgres -d postgres -v ON_ERROR_STOP=1
  -v "smoke_owner=$RELEASE_SMOKE_OWNER_ID")
"${psql[@]}" >&2 <<'SQL'
insert into profiles (user_id, display_name) values (:'smoke_owner', 'Release smoke');
SQL

stage=smoke
smoke_exit=0
smoke=("${compose[@]}" exec -T worker timeout --kill-after=5s 300s
  uv run --no-sync python -m scripts.release_smoke --revision "$revision" --deployment-id "$project")
timeout --kill-after=5s 310s "${smoke[@]}" > "$work/smoke.json" 2> "$work/smoke.log" || smoke_exit=$?
cat "$work/smoke.log" >&2
python3 - "$revision" "$project" "$work" "$smoke_exit" > "$work/report.json" <<'PY'
import json
import re
import sys
from pathlib import Path
from uuid import UUID

revision, project, directory, exit_code = sys.argv[1:]
root = Path(directory)
images = json.loads((root / "images.json").read_text())
smoke = None
try:
    candidate = json.loads((root / "smoke.json").read_text())
    owned_run = candidate["revision"] == revision and candidate["deployment_id"] == project
    if owned_run and candidate["status"] in {"passed", "failed"} and isinstance(candidate["stage"], str):
        smoke = candidate
    jobs = candidate["job_ids"]
    verified = (smoke is not None and candidate["status"] == "passed" and
                set(jobs) == {"probe_asset", "hyperframes_export"} and
                len({UUID(value) for value in jobs.values()}) == 2)
except (KeyError, TypeError, ValueError, AttributeError):
    verified = False
if smoke is None:
    for line in reversed((root / "smoke.log").read_text(errors="replace").splitlines()):
        try:
            event = json.loads(line)
            if (event.get("event") != "release_smoke.stage" or event["revision"] != revision
                    or event["deployment_id"] != project or not re.fullmatch(r"[a-z0-9_.-]{1,80}", event["stage"])):
                continue
            jobs = event["job_ids"]
            if set(jobs) != {"probe_asset", "hyperframes_export"} or len({UUID(value) for value in jobs.values()}) != 2:
                continue
        except (KeyError, TypeError, ValueError, AttributeError):
            continue
        smoke = {"revision": revision, "deployment_id": project, "stage": event["stage"],
                 "job_ids": jobs, "status": "failed", "reason": "smoke_report_missing"}
        break
passed = exit_code == "0" and verified
print(json.dumps({"revision": revision, "status": "passed" if passed else "failed",
                  "images": images, "smoke": smoke}))
sys.exit(0 if passed else 1)
PY
stage=teardown
