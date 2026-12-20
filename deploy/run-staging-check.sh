#!/usr/bin/env bash
set -euo pipefail
umask 077

if [[ $# != 3 || ! $1 =~ ^[0-9a-f]{40}$ || ! $2 =~ ^klipmatic-stage-[a-z0-9][a-z0-9-]{0,32}$ || ! -f $3 ]]; then
  printf 'Usage: %s SHA klipmatic-stage-NAME ENV_FILE\n' "$0" >&2
  exit 2
fi

revision=$1
project=$2
mode=${KLIPMATIC_STAGE_MODE:-release}
bundle_origin=${KLIPMATIC_WEB_BUNDLE_ORIGIN:-http://localhost:3000}
case "$mode" in
  release|pr) ;;
  *) printf 'Unknown staging mode: %s\n' "$mode" >&2; exit 2 ;;
esac
profile=${KLIPMATIC_RELEASE_PROFILE:-browser-only}
case "$profile" in
  browser-only|browser-compat) ;;
  *) printf 'Unknown browser staging profile: %s\n' "$profile" >&2; exit 2 ;;
esac
env_file=$(realpath "$3")
cd "$(dirname "$0")/.."
work=$(realpath "$(mktemp -d "${TMPDIR:-/tmp}/klipmatic-stage.XXXXXX")")
compose=(docker compose --project-name "$project" --env-file "$env_file"
  -f docker-compose.production.yml -f deploy/docker-compose.staging.yml)
if [[ "$profile" == browser-compat ]]; then
  if [[ "$mode" == pr ]]; then
    printf 'PR staging uses the browser-only profile.\n' >&2
    exit 2
  fi
  compose+=(-f deploy/docker-compose.staging-compat.yml)
fi
launched=false
stage=setup

finish() {
  local code=$?
  trap - EXIT
  if $launched; then
    "${compose[@]}" down --timeout 15 --volumes --remove-orphans >&2 || code=1
  fi
  if [[ -n "${KLIPMATIC_REALTIME_REPORT:-}" ]]; then
    if [[ ! -s "$work/realtime.json" ]]; then
      printf '{"status":"failed","revision":"%s","deployment_id":"%s","stage":"%s"}\n' \
        "$revision" "$project" "$stage" > "$work/realtime.json"
    fi
    cp "$work/realtime.json" "$KLIPMATIC_REALTIME_REPORT" || code=1
  fi
  if [[ -s "$work/report.json" && $code == 0 ]]; then
    cat "$work/report.json"
  else
    python3 - "$revision" "$stage" "$work" "$profile" <<'PY'
import json
import sys
from pathlib import Path

revision, stage, directory, profile = sys.argv[1:]
root = Path(directory)
report_file = root / "report.json"
report = json.loads(report_file.read_text()) if report_file.exists() and report_file.stat().st_size else {}
report.update(schema_version=2, profile=profile, revision=revision, status="failed", stage=stage)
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
export IMAGE_TAG="$revision" COMPOSE_PROJECT_NAME="$project" COMPOSE_PROFILES=''
export CLIPROXY_SESSION_CONFIG_HOST_PATH="$work/source.json"
export HYPERFRAMES_9ROUTER_ENV_FILE="$work/router.env"
export APP_URL=http://127.0.0.1:3107
export SUPABASE_PUBLIC_URL=$APP_URL R2_PUBLIC_ENDPOINT=$APP_URL
export HTTP_PROXY='' HTTPS_PROXY='' NO_PROXY='*' LLM_API_KEY='' LLM_BASE_URL='' LLM_MODEL=''
export HYPERFRAMES_ENABLED=true HYPERFRAMES_EXPORT_MODE=browser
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

stage=isolation
"${compose[@]}" config --format json > "$work/compose.json"
python3 - "$work/compose.json" "$project" "$work" "$profile" <<'PY'
import json
import sys
from pathlib import Path
from deploy.trigger import IMAGE_PREFIX, LEGACY_SERVICES, SERVICES

path, project, work, profile = sys.argv[1:]
config = json.loads(Path(path).read_text())
expected = LEGACY_SERVICES if profile == "browser-compat" else SERVICES
images = {name for name, service in config["services"].items() if service["image"].startswith(IMAGE_PREFIX)}
if images != set(expected) or any(name.startswith("hyperframes-renderer") and name not in images for name in config["services"]):
    sys.exit("Staging image set does not match the release profile")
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
up_services=()
if [[ "$mode" == pr ]]; then
  [[ "$(git rev-parse HEAD)" == "$revision" ]] || { echo 'PR staging requires the checked-out merge candidate.' >&2; exit 2; }
  bundle_origin=$APP_URL
  local_images=(edge web postgres migrate supabase-gateway minio storage-init youtube-adapter worker)
  docker buildx bake -f docker-compose.build.yml --load \
    --set "*.labels.org.opencontainers.image.revision=$revision" "${local_images[@]}" >&2
  "${compose[@]}" pull --quiet auth rest realtime bgutil-pot >&2
  up_services=(edge worker)
else
  "${compose[@]}" pull --quiet >&2
fi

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
"${compose[@]}" up -d --wait --wait-timeout 300 --no-build --pull never "${up_services[@]}" >&2

stage=identity
python3 - "$revision" "$work/compose.json" "$mode" "${compose[@]}" > "$work/images.json" <<'PY'
import json
import subprocess
import sys
from pathlib import Path

revision, path, mode, *compose = sys.argv[1:]
services = json.loads(Path(path).read_text())["services"]
images = {}
for name, service in services.items():
    if mode == "pr" and name == "hyperframes-worker":
        continue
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
        if mode == "release" and not digest:
            sys.exit(f"{name} lacks a registry digest")
        images[name] = {"image": ref, "id": image["Id"]}
        if mode == "release":
            images[name]["digest"] = digest
print(json.dumps(images))
PY

stage=realtime
realtime_exit=0
bun build apps/web/scripts/staged-realtime.mjs --target=node --loader=.py:text --outfile "$work/realtime.mjs" >&2 &&
  timeout --kill-after=5s 235s "${compose[@]}" run --rm --no-deps --pull never -T --entrypoint node \
    -e APP_URL="$APP_URL" -e SUPABASE_ANON_KEY="$SUPABASE_ANON_KEY" -e KLIPMATIC_WEB_BUNDLE_ORIGIN="$bundle_origin" \
    worker --input-type=module - "$revision" "$project" < "$work/realtime.mjs" > "$work/realtime.json" &&
  python3 -m deploy.staging_realtime "$work/realtime.json" "$revision" "$project" || realtime_exit=$?
if [[ "$mode" == pr ]]; then
  if [[ "$realtime_exit" == 0 ]]; then
    cp "$work/realtime.json" "$work/report.json"
  fi
  exit "$realtime_exit"
fi

stage=owner
psql=("${compose[@]}" exec -T postgres psql -U postgres -d postgres -v ON_ERROR_STOP=1
  -v "smoke_owner=$RELEASE_SMOKE_OWNER_ID")
"${psql[@]}" >&2 <<'SQL'
insert into profiles (user_id, display_name) values (:'smoke_owner', 'Release smoke');
SQL

stage=smoke
smoke_exit=0
smoke=("${compose[@]}" exec -T worker timeout --kill-after=5s 300s
  uv run --no-sync python -m scripts.release_smoke --revision "$revision" --deployment-id "$project" --mode browser-storage)
timeout --kill-after=5s 310s "${smoke[@]}" > "$work/smoke.json" 2> "$work/smoke.log" || smoke_exit=$?
cat "$work/smoke.log" >&2
stage=browser_export
browser_exit=0
if [[ "$smoke_exit" == 0 ]]; then
  bun build apps/web/scripts/staged-browser-export.mjs --target=node --outfile "$work/browser-smoke.mjs" >&2
  timeout --kill-after=5s 540s "${compose[@]}" run --rm --no-deps --pull never -T --entrypoint node \
    -e APP_URL="$APP_URL" -e SUPABASE_ANON_KEY="$SUPABASE_ANON_KEY" -e KLIPMATIC_CHECK_PARTIAL_LAYER_EXPORT=1 \
    worker --input-type=module - < "$work/browser-smoke.mjs" > "$work/browser.json" || browser_exit=$?
  if [[ "$browser_exit" == 0 ]]; then
    read -r browser_project browser_export < <(python3 - "$work/browser.json" <<'PY'
import json
import sys
from uuid import UUID

with open(sys.argv[1]) as source:
    browser = json.load(source)
print(UUID(browser["project_id"]), UUID(browser["export_id"]))
PY
)
    "${psql[@]}" -XqAt -v "browser_project=$browser_project" -v "browser_export=$browser_export" > "$work/browser-db.json" <<'SQL'
select json_build_object(
  'server_render_jobs', (select count(*) from jobs where project_id=:'browser_project' and type in ('hyperframes_render','hyperframes_export')),
  'saved_assets', coalesce((select json_agg(json_build_object('sha256', a.sha256, 'bytes', a.bytes))
    from hyperframe_exports e join media_assets a on a.export_id=e.id and a.storage_key=e.video_key
      and a.user_id=e.user_id and a.project_id=e.project_id and a.sha256=e.sha256 and a.bytes=e.bytes
    where e.id=:'browser_export' and e.project_id=:'browser_project' and e.browser_layer_export
      and e.status='ready' and a.status='ready' and a.media_type='video' and a.mime_type='video/mp4'), '[]'::json));
SQL
  fi
fi
python3 - "$revision" "$project" "$work" "$smoke_exit" "$browser_exit" "$profile" "$realtime_exit" > "$work/report.json" <<'PY'
import json
import re
import sys
from pathlib import Path
from uuid import UUID
from deploy.staging_realtime import verify_realtime
from deploy.trigger import BROWSER_FIXTURE_SHA

revision, project, directory, storage_exit, browser_exit, profile, realtime_exit = sys.argv[1:]
root = Path(directory)
images = json.loads((root / "images.json").read_text())
try:
    verify_realtime(json.loads((root / "realtime.json").read_text()), revision, project)
    realtime_passed = realtime_exit == "0"
except (OSError, ValueError):
    realtime_passed = False

smoke = {"revision": revision, "deployment_id": project, "status": "failed", "stage": "browser_export.verify"}
try:
    probe = json.loads((root / "smoke.json").read_text())
    probe_id = str(UUID(probe["job_ids"]["probe_asset"]))
    smoke["probe_job_id"] = probe_id
    browser = json.loads((root / "browser.json").read_text())
    export = str(UUID(browser["export_id"]))
    evidence = json.loads((root / "browser-db.json").read_text())
    recovery = browser.get("recovery", {})
    jobs = evidence["server_render_jobs"]
    verified = (realtime_passed and storage_exit == browser_exit == "0" and probe["status"] == "passed"
                and probe["revision"] == revision and probe["deployment_id"] == project
                and probe["stage"] == "browser_storage.verify" and probe["fixture_sha256"] == BROWSER_FIXTURE_SHA
                and (browser["width"], browser["height"], browser["frame_count"]) == (1080, 1920, 300)
                and (recovery.get("layer_count"), recovery.get("frame_count"), recovery.get("server_render_jobs")) == (48, 900, 0)
                and evidence["saved_assets"] == [{"sha256": browser["sha256"], "bytes": browser["bytes"]}]
                and re.fullmatch(r"[a-f0-9]{64}", browser["sha256"]) is not None and jobs == 0)
    smoke.update(export_id=export, sha256=browser["sha256"],
                 width=browser["width"], height=browser["height"], frame_count=browser["frame_count"],
                 server_render_jobs=jobs, editor_recovery=recovery)
except (OSError, KeyError, TypeError, ValueError):
    verified = False
if not verified:
    for line in reversed((root / "smoke.log").read_text(errors="replace").splitlines()):
        try:
            event = json.loads(line)
            if (event.get("event") == "release_smoke.stage" and event["revision"] == revision
                    and event["deployment_id"] == project and re.fullmatch(r"[a-z0-9_.-]{1,80}", event["stage"])):
                if storage_exit != "0":
                    smoke["stage"] = event["stage"]
                    probe_id = event.get("job_ids", {}).get("probe_asset")
                    if isinstance(probe_id, str):
                        smoke["probe_job_id"] = str(UUID(probe_id))
                break
        except (KeyError, TypeError, ValueError, AttributeError):
            continue
if not realtime_passed and storage_exit == browser_exit == "0":
    smoke["stage"] = "realtime.verify"
smoke["status"] = "passed" if verified else "failed"
print(json.dumps({"schema_version": 2, "profile": profile, "revision": revision,
                  "status": smoke["status"], "images": images, "smoke": smoke}))
sys.exit(0 if verified else 1)
PY
stage=teardown
