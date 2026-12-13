#!/usr/bin/env python3
"""Restricted SSH command used by CI. Configuration stays on the VPS."""
import json
import re
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

IMAGE_PREFIX = 'ghcr.io/raihan-rizky/klipmatic/'
SERVICES = ('postgres', 'migrate', 'supabase-gateway', 'edge', 'minio',
            'storage-init', 'youtube-adapter', 'web', 'worker', 'hyperframes-worker', 'hyperframes-renderer')
DEPENDENCIES = ('supabase/gotrue:v2.199.0', 'postgrest/postgrest:v14.18',
                'supabase/realtime:v2.177.1', 'brainicism/bgutil-ytdlp-pot-provider:latest')


def read_request(stream):
    try:
        request = json.loads(stream.readline(32769))
    except (ValueError, TypeError):
        raise SystemExit('Expected a JSON deployment request on stdin') from None
    patterns = {'commit': r'[0-9a-f]{40}', 'registry_user': r'[A-Za-z0-9][A-Za-z0-9_\[\]-]{0,99}',
                # Treat registry credentials as opaque, printable tokens. Newer
                # GitHub token formats can contain punctuation and are not SHAs.
                'registry_token': r'[!-~]{20,8192}'}
    if not isinstance(request, dict) or set(request) != set(patterns):
        raise SystemExit('Invalid deployment request fields')
    for key, pattern in patterns.items():
        if not isinstance(request[key], str) or not re.fullmatch(pattern, request[key]):
            raise SystemExit('Invalid deployment request field: ' + key)
    return request


def check_main(commit):
    head = subprocess.check_output(
        ['git', 'ls-remote', 'https://github.com/raihan-rizky/klipmatic.git', 'refs/heads/main'],
        text=True, timeout=30,
    ).split()[0]
    if head != commit:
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
        images = [IMAGE_PREFIX + service + ':' + commit for service in SERVICES]
        for image in images + list(DEPENDENCIES):
            print('Pulling:', image, flush=True)
            pull_image(docker, image)
            if image in images:
                metadata = json.loads(subprocess.check_output(['docker', 'image', 'inspect', image], text=True))[0]
                labels = metadata['Config'].get('Labels') or {}
                if labels.get('org.opencontainers.image.revision') != commit:
                    raise SystemExit('Image revision does not match tested commit: ' + image)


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
    pull_images(request)
    check_main(commit)
    config = json.loads(Path('/root/.config/klipmatic-deploy.json').read_text())

    def api(path, data=None, method=None):
        request = urllib.request.Request(
            'http://127.0.0.1:29900/api/v1/' + path,
            data=json.dumps(data).encode() if data is not None else None,
            method=method,
            headers={'Authorization': 'Bearer ' + config['token'], 'Content-Type': 'application/json'},
        )
        with urllib.request.urlopen(request, timeout=60) as response:
            return json.load(response)

    app_id = config['application_uuid']
    api('applications/' + app_id, {
        'git_commit_sha': commit,
        'docker_compose_custom_build_command': 'true',
        'docker_compose_custom_start_command': (
            'docker compose --project-name ' + app_id
            + ' -f docker-compose.production.yml -f deploy/docker-compose.coolify.yml up -d --no-build --pull never'
        ),
    }, 'PATCH')
    api('applications/' + app_id + '/envs/bulk', {'data': [{
        'key': 'IMAGE_TAG', 'value': commit, 'is_literal': True,
        'is_runtime': True, 'is_buildtime': True,
    }]}, 'PATCH')
    started = api('deploy', {'uuid': app_id, 'force': False, 'cancel_previous': 'queued'})
    deployment_id = started['deployments'][0]['deployment_uuid']
    print('Coolify deployment:', deployment_id, flush=True)
    previous = None
    deadline = time.monotonic() + 2400
    while time.monotonic() < deadline:
        deployment = api('deployments/' + deployment_id)
        status = deployment['status']
        if status != previous:
            print('Deployment status:', status, flush=True)
            previous = status
        if status == 'finished':
            if deployment.get('commit') != commit:
                raise SystemExit('Coolify did not deploy the tested commit')
            health_deadline = time.monotonic() + 180
            while True:
                try:
                    with urllib.request.urlopen('http://127.0.0.1:29903/api/health', timeout=20) as response:
                        if response.status == 200:
                            break
                except OSError:
                    pass
                if time.monotonic() >= health_deadline:
                    raise SystemExit('Application database health check did not become ready')
                time.sleep(5)
            print('Tested commit deployed; application database health check passed', flush=True)
            return
        if status in {'failed', 'cancelled-by-user', 'cancelled'}:
            raise SystemExit('Coolify deployment ' + status + ': ' + deployment_id)
        time.sleep(5)
    raise SystemExit('Timed out waiting for Coolify deployment: ' + deployment_id)


if __name__ == '__main__':
    main()
