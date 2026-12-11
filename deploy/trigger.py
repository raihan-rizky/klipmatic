#!/usr/bin/env python3
"""Restricted SSH command used by CI. Configuration stays on the VPS."""
import json
import re
import subprocess
import sys
import time
import urllib.request
from pathlib import Path


def main():
    commit = sys.stdin.readline(128).strip()
    if not re.fullmatch(r'[0-9a-f]{40}', commit):
        raise SystemExit('Expected a full Git commit SHA on stdin')
    head = subprocess.check_output(
        ['git', 'ls-remote', 'https://github.com/raihan-rizky/klipmatic.git', 'refs/heads/main'],
        text=True, timeout=30,
    ).split()[0]
    if head != commit:
        raise SystemExit('This commit has been superseded on main; refusing deployment')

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
    api('applications/' + app_id, {'git_commit_sha': commit}, 'PATCH')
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
            with urllib.request.urlopen('http://127.0.0.1:29903/api/health', timeout=20) as response:
                assert response.status == 200
            print('Tested commit deployed; application database health check passed', flush=True)
            return
        if status in {'failed', 'cancelled-by-user', 'cancelled'}:
            raise SystemExit('Coolify deployment ' + status + ': ' + deployment_id)
        time.sleep(5)
    raise SystemExit('Timed out waiting for Coolify deployment: ' + deployment_id)


if __name__ == '__main__':
    main()
