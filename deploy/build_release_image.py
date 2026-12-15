"""Publish a release image and verify layer reuse for worker startup fixes."""

import argparse
import json
import os
from pathlib import Path
import re
import subprocess

from deploy.trigger import IMAGE_PREFIX, REVISION_LABEL, SERVICES

BASE_REVISION = '504ffa3db63d5176381d017a26c9aa1f13f2bf63'
BASE_DIGESTS = {
    'worker': 'sha256:475b21f3549029fcf25ec4a39d726f98110640179273358c5b36ac87e812b792',
    'hyperframes-renderer': 'sha256:f275d98d5f14fbd487f94b50323ba873fcef6e3ef524829d567b68a776535949',
}
WORKER_FILES = {
    'apps/downloader/app/source_runtime.py': '/work/apps/downloader/app/source_runtime.py',
    'apps/downloader/browser-runtime/preflight.mjs': '/work/apps/downloader/browser-runtime/preflight.mjs',
    'apps/downloader/scripts/release_smoke.py': '/work/apps/downloader/scripts/release_smoke.py',
    'apps/downloader/scripts/fixtures/browser-smoke.mp4': '/work/apps/downloader/scripts/fixtures/browser-smoke.mp4',
}
RELEASE_FILES = {
    '.github/tests/test_coolify_deployment.py',
    '.github/tests/test_deploy_trigger.py',
    '.github/workflows/coolify.yml',
    'apps/downloader/tests/test_source_runtime.py',
    'deploy/README.md',
    'deploy/build_release_image.py',
    'deploy/run-staging-check.sh',
    'deploy/trigger.py',
}
PLATFORM = 'linux/amd64'
REPOSITORY_LABEL = 'org.opencontainers.image.source=https://github.com/raihan-rizky/klipmatic'


def worker_changes(changes):
    shared = {'.dockerignore', 'packages/hyperframes/assets/fonts.json', 'packages/shared/src/workerEvents.ts'}
    return {path for path in changes if path in shared or
            (path.startswith('apps/downloader/') and not path.startswith('apps/downloader/tests/'))}


def uses_worker_recipe(revision):
    definitions = json.loads(subprocess.check_output(
        ['docker', 'buildx', 'bake', '-f', 'docker-compose.build.yml', '--print', 'worker'], text=True,
    ))
    return definitions['target']['worker'] == {
        'context': '.',
        'dockerfile': 'apps/downloader/Dockerfile',
        'args': {'SOURCE_REVISION': revision},
        'tags': [f'{IMAGE_PREFIX}worker:{revision}'],
    }


def compact_dockerfile(service, changes):
    if service == 'worker':
        changes = worker_changes(changes)
    if service not in BASE_DIGESTS or changes - (RELEASE_FILES | WORKER_FILES.keys()):
        return None
    lines = [f'FROM {IMAGE_PREFIX}{service}@{BASE_DIGESTS[service]}']
    if service == 'worker':
        for source, target in WORKER_FILES.items():
            if source in changes:
                path = Path(source)
                if not path.is_file() or path.is_symlink():
                    return None
                lines.append(f'COPY {source} {target}')
        lines.extend(('ARG SOURCE_REVISION', 'ENV SOURCE_REVISION=${SOURCE_REVISION}'))
    return '\n'.join([*lines, ''])


def image_layers(repository, reference):
    inspect = ['docker', 'buildx', 'imagetools', 'inspect', '--raw']
    manifest = json.loads(subprocess.check_output([*inspect, reference], text=True))
    if 'manifests' in manifest:
        platform = next(entry for entry in manifest['manifests']
                        if entry.get('platform', {}).get('os') == 'linux'
                        and entry.get('platform', {}).get('architecture') == 'amd64')
        manifest = json.loads(subprocess.check_output([*inspect, f"{repository}@{platform['digest']}"], text=True))
    return tuple(layer['digest'] for layer in manifest['layers'])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('service', choices=SERVICES)
    service = parser.parse_args().service
    revision = os.environ.get('IMAGE_TAG', '')
    head = subprocess.check_output(['git', 'rev-parse', 'HEAD'], text=True).strip()
    if not re.fullmatch(r'[0-9a-f]{40}', revision) or head != revision:
        raise SystemExit('The image tag must match the checked-out release commit')

    dockerfile = None
    if service in BASE_DIGESTS and subprocess.run(
        ['git', 'merge-base', '--is-ancestor', BASE_REVISION, revision], check=False,
    ).returncode == 0:
        changed_paths = subprocess.check_output([
            'git', 'diff', '--no-renames', '--name-only', '-z', BASE_REVISION, revision,
        ], encoding='utf-8')
        changes = set(changed_paths.split('\0')) - {''}
        dockerfile = compact_dockerfile(service, changes)
        if dockerfile and service == 'worker' and not uses_worker_recipe(revision):
            dockerfile = None

    revision_label = f'{REVISION_LABEL}={revision}'
    if dockerfile is None:
        subprocess.run([
            'docker', 'buildx', 'bake', '-f', 'docker-compose.build.yml', service, '--push',
            '--set', f'*.platform={PLATFORM}', '--set', f'*.labels.{REPOSITORY_LABEL}',
            '--set', f'*.labels.{revision_label}',
        ], check=True)
        return

    repository = IMAGE_PREFIX + service
    reference = f'{repository}:{revision}'
    command = [
        'docker', 'buildx', 'build', '--file', '-', '--platform', PLATFORM, '--push', '--tag', reference,
        '--label', REPOSITORY_LABEL, '--label', revision_label,
    ]
    if service == 'worker':
        command.extend(('--build-arg', f'SOURCE_REVISION={revision}'))
    print(f'Building {service} on the pinned layers from {BASE_REVISION}', flush=True)
    subprocess.run([*command, '.'], input=dockerfile, text=True, check=True)

    base_layers = image_layers(repository, f'{repository}@{BASE_DIGESTS[service]}')
    release_layers = image_layers(repository, reference)
    patched_layers = len(changes & WORKER_FILES.keys()) if service == 'worker' else 0
    if release_layers[:len(base_layers)] != base_layers or len(release_layers) != len(base_layers) + patched_layers:
        raise SystemExit(f'The published {service} image did not preserve its pinned layers')
    print(f'{service} reused {len(base_layers)} layers and added {patched_layers}', flush=True)


if __name__ == '__main__':
    main()
