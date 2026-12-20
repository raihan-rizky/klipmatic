#!/usr/bin/env python3
"""Restricted SSH command used by CI. Configuration stays on the VPS."""
import json
import re
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path
from uuid import UUID

IMAGE_PREFIX = 'ghcr.io/raihan-rizky/klipmatic/'
SERVICES = ('postgres', 'migrate', 'supabase-gateway', 'edge', 'minio',
            'storage-init', 'youtube-adapter', 'web', 'worker', 'hyperframes-worker')
LEGACY_SERVICES = (*SERVICES, 'hyperframes-renderer')
DEPENDENCIES = ('supabase/gotrue:v2.199.0', 'postgrest/postgrest:v14.18',
                'supabase/realtime:v2.177.1', 'brainicism/bgutil-ytdlp-pot-provider:latest')
CLAIMERS = ('worker', 'hyperframes-worker')
FAILED_DEPLOYMENT_STATES = {'failed', 'cancelled-by-user', 'cancelled'}
REVISION_LABEL = 'org.opencontainers.image.revision'
SMOKE_JOBS = {'probe_asset', 'hyperframes_export'}
BROWSER_SMOKE_JOBS = {'probe_asset'}
BROWSER_FIXTURE_SHA = 'cf5f21c10c9bf531a4c578fb14e1a95f25df0c185cd0e01e574cba25df58129c'
SMOKE_DEADLINE = 300
DRAIN_SECONDS = 960
DEPLOY_REJECTION_CODES = {400, 401, 403, 404, 422}


def _job_ids(values, kinds=SMOKE_JOBS):
    try:
        if set(values) == kinds and len({UUID(value) for value in values.values()}) == len(kinds):
            return values
    except (TypeError, ValueError, AttributeError):
        pass
    return {}


def verify_staging(receipt, commit, *, minimum_version=1):
    required = 'Successful staging evidence for the exact revision is required'
    if not isinstance(receipt, dict) or receipt.get('revision') != commit or receipt.get('status') != 'passed':
        raise SystemExit(required)
    smoke = receipt.get('smoke')
    version = receipt.get('schema_version', 1)
    if type(version) is not int or version not in (1, 2) or version < minimum_version:
        raise SystemExit(required)
    if not isinstance(smoke, dict) or smoke.get('revision') != commit or smoke.get('status') != 'passed':
        raise SystemExit(required)
    if version == 1:
        if smoke.get('stage') != 'hyperframes_export.verify' or not _job_ids(smoke.get('job_ids')):
            raise SystemExit(required)
        services = LEGACY_SERVICES
    else:
        profile = receipt.get('profile')
        if profile not in ('browser-only', 'browser-compat'):
            raise SystemExit(required)
        services = SERVICES if profile == 'browser-only' else LEGACY_SERVICES
        if (smoke.get('stage') != 'browser_export.verify' or type(smoke.get('server_render_jobs')) is not int
                or smoke.get('server_render_jobs') != 0
                or (smoke.get('width'), smoke.get('height'), smoke.get('frame_count')) != (1080, 1920, 300)
                or not re.fullmatch(r'[a-f0-9]{64}', str(smoke.get('sha256')))
                or not _job_ids({'probe_asset': smoke.get('probe_job_id')}, BROWSER_SMOKE_JOBS)
                or not _job_ids({'export': smoke.get('export_id')}, {'export'})):
            raise SystemExit(required)
    images = receipt.get('images')
    if not isinstance(images, dict) or set(images) != set(services):
        raise SystemExit(required)
    for service in services:
        image = images.get(service)
        prefix = IMAGE_PREFIX + service
        if (not isinstance(image, dict) or image.get('image') != prefix + ':' + commit
                or not isinstance(image.get('id'), str) or not re.fullmatch(r'sha256:[0-9a-f]{64}', image['id'])
                or not isinstance(image.get('digest'), str)
                or not re.fullmatch(re.escape(prefix) + r'@sha256:[0-9a-f]{64}', image['digest'])):
            raise SystemExit(required + ' for ' + service)
    return images


def verify_host_staging(receipt, commit, minimum_version):
    if type(minimum_version) is not int or minimum_version not in (1, 2):
        raise SystemExit('The installed staging receipt minimum must be 1 or 2')
    verify_staging(receipt, commit, minimum_version=minimum_version)
    if receipt.get('schema_version') == 2 and minimum_version != 2:
        raise SystemExit('Set the installed receipt minimum to version 2 before the browser cutover')


def read_request(stream):
    try:
        request = json.loads(stream.readline(32769))
    except (ValueError, TypeError):
        raise SystemExit('Expected a JSON deployment request on stdin') from None
    patterns = {'commit': r'[0-9a-f]{40}', 'registry_user': r'[A-Za-z0-9][A-Za-z0-9_\[\]-]{0,99}',
                # Treat registry credentials as opaque, printable tokens. Newer
                # GitHub token formats can contain punctuation and are not SHAs.
                'registry_token': r'[!-~]{20,8192}'}
    if not isinstance(request, dict) or set(request) != {*patterns, 'staging'}:
        raise SystemExit('Invalid deployment request fields')
    for key, pattern in patterns.items():
        if not isinstance(request[key], str) or not re.fullmatch(pattern, request[key]):
            raise SystemExit('Invalid deployment request field: ' + key)
    verify_staging(request['staging'], request['commit'])
    return request


def check_main(commit):
    head = subprocess.check_output(
        ['git', 'ls-remote', 'https://github.com/raihan-rizky/klipmatic.git', 'refs/heads/main'],
        text=True, timeout=30,
    ).split()
    if not head or head[0] != commit:
        raise SystemExit('This commit has been superseded on main; refusing deployment')


def pull_image(docker, image):
    transient_errors = ('connection reset by peer', 'i/o timeout', 'tls handshake timeout', 'unexpected eof')
    for attempt in range(3):
        result = subprocess.run(docker + ['pull', image], capture_output=True, text=True, timeout=900)
        if result.returncode == 0:
            return
        # Registry errors can contain a temporary, signed blob URL.
        detail = re.sub(r'https?://[^\s"<>]+', '[registry URL]', result.stderr)
        if attempt == 2 or not any(error in detail.lower() for error in transient_errors):
            raise SystemExit('Image pull failed: ' + image + '\n' + detail[-1000:])
        print('Retrying image pull after a registry connection error:', image, flush=True)
        time.sleep(5 * (attempt + 1))


def pull_images(request):
    commit = request['commit']
    images = verify_staging(request['staging'], commit)
    # The short-lived Actions token is supplied on stdin, never in argv or logs.
    # Registry credentials disappear before Coolify starts its helper container.
    with tempfile.TemporaryDirectory(prefix='klipmatic-registry-', dir='/run') as directory:
        docker = ['docker', '--config', directory]
        login = subprocess.run(
            docker + ['login', 'ghcr.io', '--username', request['registry_user'], '--password-stdin'],
            input=request['registry_token'] + '\n', text=True, capture_output=True, timeout=60,
        )
        if login.returncode:
            raise SystemExit('GHCR authentication failed')
        Path(directory, 'config.json').chmod(0o600)
        for service in images:
            evidence = images[service]
            image = evidence['image']
            print('Pulling:', image, flush=True)
            pull_image(docker, image)
            metadata = json.loads(subprocess.check_output(['docker', 'image', 'inspect', image],
                                                          text=True, timeout=30))[0]
            labels = metadata['Config'].get('Labels') or {}
            if (labels.get(REVISION_LABEL) != commit or metadata['Id'] != evidence['id']
                    or evidence['digest'] not in (metadata.get('RepoDigests') or [])):
                raise SystemExit('Pulled image does not match staging evidence: ' + image)
        for image in DEPENDENCIES:
            print('Pulling:', image, flush=True)
            pull_image(docker, image)


def load_config():
    return json.loads(Path('/root/.config/klipmatic-deploy.json').read_text())


def api(token, path, data=None, method=None):
    request = urllib.request.Request(
        'http://127.0.0.1:29900/api/v1/' + path,
        data=json.dumps(data).encode() if data is not None else None,
        method=method,
        headers={'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'},
    )
    with urllib.request.urlopen(request, timeout=60) as response:
        return json.load(response)


def configure_release(token, app_id, commit, *, browser=False, remove_renderer=False):
    api(token, 'applications/' + app_id, {
        'git_commit_sha': commit,
        'docker_compose_custom_build_command': 'true',
        'docker_compose_custom_start_command': (
            'docker compose --project-name ' + app_id
            + ' -f docker-compose.production.yml -f deploy/docker-compose.coolify.yml up -d --no-build --pull never'
            + (' --remove-orphans' if remove_renderer else '')
        ),
    }, 'PATCH')
    variables = [{
        'key': 'IMAGE_TAG', 'value': commit, 'is_literal': True,
        'is_runtime': True, 'is_buildtime': True,
    }]
    if browser:
        variables.append({'key': 'HYPERFRAMES_EXPORT_MODE', 'value': 'browser', 'is_literal': True,
                          'is_runtime': True, 'is_buildtime': False})
    api(token, 'applications/' + app_id + '/envs/bulk', {'data': variables}, 'PATCH')


def container_ids(app_id, service, *, timeout=20):
    return subprocess.check_output([
        'docker', 'ps', '--quiet', '--no-trunc',
        '--filter', 'label=com.docker.compose.project=' + app_id,
        '--filter', 'label=com.docker.compose.service=' + service,
    ], timeout=timeout, text=True).split()


def container_revision(container):
    revision = subprocess.check_output([
        'docker', 'inspect', '--type', 'container', '--format',
        '{{ index .Config.Labels "' + REVISION_LABEL + '" }}', container,
    ], timeout=20, text=True).strip()
    return revision if re.fullmatch(r'[0-9a-f]{40}', revision) else None


def web_identity(app_id):
    # The list response already carries both the container ID and its labels.
    command = [
        'docker', 'ps', '--no-trunc', '--filter', 'label=com.docker.compose.project=' + app_id,
        '--filter', 'label=com.docker.compose.service=web',
        '--format', '{{.ID}} {{.Label "' + REVISION_LABEL + '"}}',
    ]
    for timeout in (20, 60):
        try:
            rows = subprocess.check_output(command, timeout=timeout, text=True).splitlines()
            break
        except subprocess.TimeoutExpired:
            if timeout == 60:
                raise
            print('Docker web identity lookup timed out; retrying once', flush=True)
            time.sleep(3)
    if len(rows) != 1:
        return None, None
    container, _, revision = rows[0].partition(' ')
    if not re.fullmatch(r'[0-9a-f]{64}', container):
        return None, None
    return container, revision if re.fullmatch(r'[0-9a-f]{40}', revision) else None


def prune_release_images(live_revision, staged_revision=None, *, dry_run=False):
    if not live_revision:
        print('Skipped Klipmatic image cleanup because the live revision is unknown', flush=True)
        return False

    repositories = {IMAGE_PREFIX + service for service in LEGACY_SERVICES}
    keep = {live_revision, staged_revision}
    try:
        images = subprocess.check_output([
            'docker', 'image', 'ls', '--no-trunc', '--digests', '--format',
            '{{.Repository}} {{.Tag}} {{.Digest}} {{.ID}}',
        ], timeout=60, text=True)
        obsolete = {}
        for line in images.splitlines():
            repository, tag, digest, image_id = line.split()
            if (repository in repositories and tag not in keep and re.fullmatch(r'[0-9a-f]{40}', tag)
                    and re.fullmatch(r'sha256:[0-9a-f]{64}', digest)):
                obsolete[repository + ':' + tag] = image_id

        removable = []
        if obsolete:
            containers = subprocess.check_output([
                'docker', 'container', 'ls', '--all', '--quiet', '--no-trunc',
            ], timeout=60, text=True).split()
            in_use = set()
            if containers:
                in_use = set(subprocess.check_output([
                    'docker', 'container', 'inspect', '--format', '{{.Image}} {{.Config.Image}}', *containers,
                ], timeout=60, text=True).split())
            removable = sorted(ref for ref, image_id in obsolete.items() if ref not in in_use and image_id not in in_use)

        if removable and not dry_run:
            subprocess.run(['docker', 'image', 'rm', '--no-prune', *removable],
                           check=True, capture_output=True, text=True, timeout=120)
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        detail = getattr(error, 'stderr', None) or str(error)
        print('Klipmatic image cleanup failed:', detail.strip()[-1000:], flush=True)
        return False

    print(json.dumps({'event': 'release.image_cleanup', 'live_revision': live_revision,
                      'staged_revision': staged_revision, 'retained_in_use': len(obsolete) - len(removable),
                      **({'would_remove': removable} if dry_run else {'removed': len(removable)})}), flush=True)
    return True


def claimer_ids(app_id):
    return [container for service in CLAIMERS for container in container_ids(app_id, service)]


def drain_claimers(app_id, old_claimers):
    if old_claimers:
        print('Draining active queue claimers:', len(old_claimers), flush=True)
        subprocess.run(['docker', 'stop', '--time', str(DRAIN_SECONDS), *old_claimers],
                       check=True, timeout=DRAIN_SECONDS + 30, capture_output=True)
    if claimer_ids(app_id):
        raise SystemExit('Queue claimers are still running; Coolify deployment was not started')


def restore_claimers(token, app_id, previous_web, old_claimers, configuration_changed):
    if web_identity(app_id) != previous_web:
        print('Web container changed during deployment; inspect the active revision before restoring', flush=True)
        return
    current = set(claimer_ids(app_id))
    if current - set(old_claimers):
        print('Queue claimers changed during deployment; inspect their revisions before restoring', flush=True)
        return
    prior = previous_web[1]
    stopped = [container for container in old_claimers if container not in current]
    try:
        if configuration_changed and prior:
            configure_release(token, app_id, prior)
    finally:
        if stopped:
            subprocess.run(['docker', 'start', *stopped], check=True, timeout=80, capture_output=True)
            print('Restarted prior queue claimers:', len(stopped), flush=True)


def browser_cutover_applied(app_id):
    databases = container_ids(app_id, 'postgres')
    if len(databases) != 1:
        raise SystemExit('Could not verify the active database cutover state')
    result = subprocess.check_output(['docker', 'exec', databases[0], 'psql', '-U', 'postgres', '-d', 'postgres',
                                      '-XAt', '-v', 'ON_ERROR_STOP=1', '-c',
                                      "select exists(select 1 from pg_constraint where "
                                      "conrelid='public.jobs'::regclass and conname='jobs_no_server_final_render')"],
                                     text=True, timeout=30).strip()
    if result not in ('t', 'f'):
        raise SystemExit('Could not verify the active database cutover state')
    return result == 't'


def wait_deployment(token, deployment_id):
    previous = None
    deadline = time.monotonic() + 2400
    while time.monotonic() < deadline:
        deployment = api(token, 'deployments/' + deployment_id)
        status = deployment['status']
        if status != previous:
            print('Deployment status:', status, flush=True)
            previous = status
        if status == 'finished' or status in FAILED_DEPLOYMENT_STATES:
            return deployment
        time.sleep(5)
    raise SystemExit('Timed out waiting for Coolify deployment: ' + deployment_id)


def wait_for_web():
    deadline = time.monotonic() + 180
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen('http://127.0.0.1:29903/api/health', timeout=20) as response:
                if response.status == 200:
                    return
        except OSError:
            pass
        time.sleep(5)
    raise SystemExit('Application database health check did not become ready')


def verify_web_export_mode(container):
    try:
        mode = subprocess.check_output(['docker', 'exec', container, 'bun', '-e',
                                        'process.stdout.write(process.env.HYPERFRAMES_EXPORT_MODE ?? "")'],
                                       text=True, timeout=30).strip()
    except (OSError, subprocess.SubprocessError):
        raise SystemExit('Could not verify the active web export mode') from None
    if mode != 'browser':
        raise SystemExit('The active web export mode must be browser for this release')


def _safe_smoke_record(record, revision, deployment_id, kinds=SMOKE_JOBS):
    if not isinstance(record, dict) or record.get('revision') != revision or record.get('deployment_id') != deployment_id:
        return None
    stage = record.get('stage')
    if not isinstance(stage, str) or not re.fullmatch(r'[a-z0-9_.-]{1,80}', stage):
        return None
    return {'revision': revision, 'deployment_id': deployment_id, 'stage': stage,
            'job_ids': _job_ids(record.get('job_ids'), kinds)}


def _last_smoke_stage(stderr, revision, deployment_id, kinds=SMOKE_JOBS):
    if isinstance(stderr, bytes):
        stderr = stderr.decode(errors='replace')
    latest = None
    for line in (stderr or '').splitlines():
        try:
            record = json.loads(line)
        except ValueError:
            continue
        if isinstance(record, dict) and record.get('event') == 'release_smoke.stage':
            safe = _safe_smoke_record(record, revision, deployment_id, kinds)
            if safe:
                latest = safe
                print(json.dumps({'event': 'release_smoke.stage', **safe}), flush=True)
    return latest


def wait_for_smoke_claimers(app_id, required=SMOKE_JOBS):
    query = """
        select distinct kind
        from worker_capacity cross join unnest(supported_types) as supported(kind)
        where kind in ('probe_asset', 'hyperframes_export')
          and ready and not (kind = any(blocked_types))
          and reported_at > statement_timestamp() - interval '30 seconds'
    """
    deadline = time.monotonic() + SMOKE_DEADLINE
    previous_missing = None
    while (remaining := deadline - time.monotonic()) > 0:
        ready = set()
        try:
            databases = container_ids(app_id, 'postgres', timeout=min(remaining, 20))
            remaining = deadline - time.monotonic()
            if len(databases) == 1 and remaining > 0:
                ready = set(subprocess.check_output([
                    'docker', 'exec', databases[0], 'psql', '-XqAt', '-U', 'postgres', '-d', 'postgres',
                    '-v', 'ON_ERROR_STOP=1', '-c', query,
                ], timeout=min(remaining, 20), text=True, stderr=subprocess.DEVNULL).split())
        except (OSError, subprocess.SubprocessError):
            pass
        missing = sorted(required - ready)
        if missing != previous_missing:
            print(json.dumps({'event': 'release.worker_readiness', 'waiting_for': missing}), flush=True)
            previous_missing = missing
        if not missing and time.monotonic() < deadline:
            return True
        time.sleep(min(5, max(0, deadline - time.monotonic())))
    return False


def run_release_smoke(app_id: str, revision: str, deployment_id: str, *, browser=False) -> dict[str, object]:
    failure = {'revision': revision, 'deployment_id': deployment_id, 'status': 'failed',
               'stage': 'worker_container', 'job_ids': {}}
    kinds = BROWSER_SMOKE_JOBS if browser else SMOKE_JOBS
    if not (wait_for_smoke_claimers(app_id, kinds) if browser else wait_for_smoke_claimers(app_id)):
        return {**failure, 'stage': 'worker_readiness', 'reason': 'worker_capacity_timeout'}
    try:
        workers = container_ids(app_id, 'worker')
        if len(workers) != 1 or container_revision(workers[0]) != revision:
            return {**failure, 'reason': 'worker_image_mismatch'}
        result = subprocess.run([
            'docker', 'exec', workers[0], 'timeout', '--kill-after=5s', f'{SMOKE_DEADLINE}s',
            'uv', 'run', '--no-sync', 'python', '-m', 'scripts.release_smoke',
            '--revision', revision, '--deployment-id', deployment_id,
            *(['--mode', 'browser-storage'] if browser else []),
        ], capture_output=True, text=True, timeout=SMOKE_DEADLINE + 10)
    except subprocess.TimeoutExpired as error:
        last = _last_smoke_stage(error.stderr, revision, deployment_id, kinds)
        return {**failure, **(last or {}), 'reason': 'host_wait_expired'}
    except (OSError, subprocess.CalledProcessError) as error:
        return {**failure, 'reason': type(error).__name__}

    last = _last_smoke_stage(result.stderr, revision, deployment_id, kinds)
    try:
        report = json.loads(result.stdout)
    except (ValueError, TypeError):
        report = None
    safe = _safe_smoke_record(report, revision, deployment_id, kinds)
    stage = 'browser_storage.verify' if browser else 'hyperframes_export.verify'
    if (result.returncode == 0 and safe and report.get('status') == 'passed'
            and safe['stage'] == stage and safe['job_ids']
            and (not browser or report.get('fixture_sha256') == BROWSER_FIXTURE_SHA)):
        return {**safe, 'status': 'passed'}
    reason = report.get('reason') if safe else None
    if not isinstance(reason, str) or not re.fullmatch(r'[A-Za-z0-9_.-]{1,80}', reason):
        reason = 'container_timeout' if result.returncode in (124, 137) else 'worker_smoke_failed'
    return {**failure, **(safe or last or {}), 'reason': reason}


def main():
    request = read_request(sys.stdin)
    commit = request['commit']
    check_main(commit)
    import fcntl
    with open('/run/lock/klipmatic-deploy.lock', 'w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        deploy(request)


def deploy(request):
    commit = request['commit']
    config = load_config()
    app_id = config['application_uuid']
    token = config['token']
    if not re.fullmatch(r'[a-z0-9][a-z0-9_-]{0,80}', app_id):
        raise SystemExit('The installed Coolify application ID is invalid')
    receipt = request['staging']
    verify_host_staging(receipt, commit, config.get('minimum_receipt_version', 1))
    browser = receipt.get('schema_version') == 2
    browser_only = browser and receipt['profile'] == 'browser-only'

    prune_release_images(web_identity(app_id)[1], commit)
    pull_images(request)
    check_main(commit)
    previous_web = web_identity(app_id)
    old_claimers = claimer_ids(app_id)
    requested = False
    configuration_changed = False
    failed = False
    try:
        drain_claimers(app_id, old_claimers)
        check_main(commit)
        configuration_changed = True
        if browser:
            configure_release(token, app_id, commit, browser=True, remove_renderer=browser_only)
        else:
            configure_release(token, app_id, commit)
        requested = True
        try:
            started = api(token, 'deploy', {'uuid': app_id, 'force': False, 'cancel_previous': 'queued'})
        except urllib.error.HTTPError as error:
            if error.code in DEPLOY_REJECTION_CODES:
                requested = False
                raise SystemExit(f'Coolify rejected the deployment request (HTTP {error.code})') from None
            raise
        deployment_id = started['deployments'][0]['deployment_uuid']
        if not re.fullmatch(r'[A-Za-z0-9._-]{1,128}', deployment_id):
            raise SystemExit('Coolify returned an invalid deployment ID')
        print('Coolify deployment:', deployment_id, 'prior revision:', previous_web[1], flush=True)
        deployment = wait_deployment(token, deployment_id)
        status = deployment['status']
        if status in FAILED_DEPLOYMENT_STATES:
            failed = True
            raise SystemExit('Coolify deployment ' + status + ': ' + deployment_id)
    except (Exception, SystemExit):
        if not requested or failed:
            try:
                if browser and configuration_changed and browser_cutover_applied(app_id):
                    print('The database cutover committed. Recover with a staging-verified browser build or paused mode.', flush=True)
                else:
                    restore_claimers(token, app_id, previous_web, old_claimers, configuration_changed)
            except (Exception, SystemExit) as error:
                print('Prior queue claimers could not be restarted:', type(error).__name__, flush=True)
        raise

    active_web, active = web_identity(app_id)
    if deployment.get('commit') != commit or active != commit:
        raise SystemExit('Coolify did not deploy the tested commit; active revision ' + str(active))
    try:
        wait_for_web()
    except SystemExit as error:
        raise SystemExit(f"Web health failed for active revision {active}: {error}") from None
    if browser:
        verify_web_export_mode(active_web)
    smoke = (run_release_smoke(app_id, commit, deployment_id, browser=True) if browser
             else run_release_smoke(app_id, commit, deployment_id))
    if smoke['status'] != 'passed':
        active = web_identity(app_id)[1]
        print(json.dumps({'event': 'release.failed', 'active_revision': active, 'smoke': smoke}), flush=True)
        raise SystemExit(f"Worker smoke failed for active revision {active} at {smoke['stage']}")
    print(json.dumps({'event': 'release.verified', 'active_revision': active, 'smoke': smoke}), flush=True)
    prune_release_images(active)


if __name__ == '__main__':
    if len(sys.argv) in (4, 5) and sys.argv[1] == '--verify-staging':
        try:
            minimum = int(sys.argv[4]) if len(sys.argv) == 5 else 1
            verify_staging(json.loads(Path(sys.argv[2]).read_text()), sys.argv[3], minimum_version=minimum)
        except (OSError, ValueError):
            raise SystemExit('Could not read staging evidence') from None
    else:
        main()
