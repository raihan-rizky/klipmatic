"""Publish a release image and verify reuse of pinned production layers."""

import argparse
import json
import os
from pathlib import Path
import re
import subprocess

from deploy.trigger import IMAGE_PREFIX, REVISION_LABEL, SERVICES

PATCH_BASES = {
    'worker': (
        'f5eee98acc4d81cd947a3295ad290c5a922b06f5',
        'sha256:14ec34947a6596fba47142222877917f4620e9c1390adb8ec8fe9cfce77f8744',
    ),
    'hyperframes-renderer': (
        '504ffa3db63d5176381d017a26c9aa1f13f2bf63',
        'sha256:f275d98d5f14fbd487f94b50323ba873fcef6e3ef524829d567b68a776535949',
    ),
}
LIVE_WORKER_PATCH_BASE = (
    'e9876b2e46711fa60c918d7ec43803482281d57e',
    'sha256:114ed8cf68eb34b14524f56f27974b247641192754c81b322df3f7b5639b6b9e',
)
RUNNING_BASE = '560c391fe0998c9d7c6488ace90c8440c25d084b'
WORKER_BASE = 'ff61b562f4ea602d41d93793740429992c7fee7b'
RUNNING_DIGESTS = {
    'worker': 'sha256:fdcac1a4f038667b255338c39ec273f576ecb7683f1f4d1285bbee9de3ce8eb1',
    'postgres': 'sha256:177cad0e68c798e6e11071782b0e2ef8fc9f5bf1c36b8a43c6e7559c781bda92',
    'migrate': 'sha256:a0ecf2d40ca23402ee6c01ae8ea4ac7bfb3d31458a22137ab1e095d46cc9f214',
    'minio': 'sha256:e6218f74b802e0eefc0a1f9752151e91ea89e0532f3d4a20b2cdfed1b8a79d65',
    'storage-init': 'sha256:f01a404056c79edce46a112b38f0954d3f101d116373c8d2025881eef2a5f356',
    'youtube-adapter': 'sha256:ad97849a131132fb3b711fadb0f92a978343caab9fc3e0f7304c701e6882aa61',
}
UNCHANGED_CONTEXTS = {
    'postgres': 'deploy/postgres/',
    'migrate': 'packages/db/',
    'minio': 'deploy/minio/',
    'storage-init': 'deploy/minio/',
    'youtube-adapter': 'apps/youtube-adapter/',
}
SOUND_CATALOGS = (
    'packages/hyperframes/assets/original-sounds.json',
    'packages/hyperframes/assets/kenney-sounds.json',
)
STYLE_CATALOG = 'packages/hyperframes/assets/luna-profiles.json'
GRAPHIC_CATALOG = 'packages/hyperframes/assets/graphic-accents.json'
RUNNING_WORKER_FILES = {
    'apps/downloader/app/hyperframes/' + name for name in (
        'action_direction.py', 'layer_generation.py', 'layer_modules.py', 'layer_prompt.py',
        'motion_tracks.py', 'sound_cues.py', 'storyboard.py', 'layer_response.py',
        'draft_shots.py', 'personal_keys.py',
        'brief_art.py', 'brief_planner.py', 'brief_profiles.py',
    )
}
WORKER_DOCKERFILE = 'apps/downloader/Dockerfile'
REFERENCE_PLAYER_SOURCE = 'packages/hyperframes/src/'
FONTS_COPY = 'COPY packages/hyperframes/assets/fonts.json /work/packages/hyperframes/assets/fonts.json'

WORKER_FILES = {
    f'apps/downloader/{path}': f'/work/apps/downloader/{path}'
    for path in (
        'app/candidate_batch.py',
        'app/candidate_ranking.py',
        'app/candidate_tracking.py',
        'app/ffmpeg.py',
        'app/handlers/analyze.py',
        'app/handlers/fetch_segments.py',
        'app/handlers/probe_asset.py',
        'app/handlers/render_previews.py',
        'app/handlers/transcribe.py',
        'app/prompts/highlights_v2.py',
        'app/providers/local_transcription.py',
        'app/providers/transcription.py',
        'app/queue.py',
        'app/segment_cache.py',
        'app/transcription_checkpoints.py',
        'app/handlers/ingest.py',
        'app/browser_protocol.py',
        'app/hyperframes/brief_art.py',
        'app/hyperframes/brief_planner.py',
        'app/hyperframes/coupled_motion.py',
        'app/hyperframes/layer_generation.py',
        'app/hyperframes/layer_response.py',
        'app/hyperframes/draft_shots.py',
        'app/hyperframes/generation_motion.py',
        'app/hyperframes/personal_keys.py',
        'app/hyperframes/reference_review.py',
        'app/hyperframes/storyboard.py',
        'app/hyperframes/swiss_grid.py',
        'app/hyperframes/mechanism_art.py',
        'app/hyperframes/scene_direction.py',
        'app/hyperframes/metering.py',
        'app/hyperframes/sound_cues.py',
        'app/reaper.py',
        'app/hyperframes/layer_modules.py',
        'app/hyperframes/layer_prompt.py',
        'app/media_batch.py',
        'app/observability.py',
        'app/session_resources.py',
        'app/source_runtime.py',
        'app/source_session.py',
        'app/source_urls.py',
        'app/worker.py',
        'app/ytdlp.py',
        'browser-runtime/browser.mjs',
        'browser-runtime/preflight.mjs',
        'browser-runtime/proxy.mjs',
        'browser-runtime/runner.mjs',
        'browser-runtime/share-links.mjs',
        'scripts/fixtures/browser-smoke.mp4',
        'scripts/release_smoke.py',
        'scripts/verify_worker_image.py',
    )
}
WORKER_FILES.update({path: f'/work/{path}' for path in (*SOUND_CATALOGS, GRAPHIC_CATALOG)})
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
    shared = {'.dockerignore', 'packages/hyperframes/assets/fonts.json', 'packages/shared/src/workerEvents.ts',
              *SOUND_CATALOGS, STYLE_CATALOG, GRAPHIC_CATALOG}
    tests = ('apps/downloader/tests/', 'apps/downloader/browser-runtime/test/')
    reference_inputs = (REFERENCE_PLAYER_SOURCE, 'packages/hyperframes/assets/generation-references/',
                        'packages/hyperframes/assets/fonts/')
    shared.update(('packages/hyperframes/scripts/style-examples/render-take.ts',
                   'packages/hyperframes/scripts/style-examples/review-pixels.ts'))
    return {path for path in changes if path in shared or path.startswith(reference_inputs) or
            (path.startswith('apps/downloader/') and not path.startswith(tests))}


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


def compact_dockerfile(service, changes, *, base=None):
    if service == 'worker':
        changes = worker_changes(changes)
    if service not in PATCH_BASES or changes - (RELEASE_FILES | WORKER_FILES.keys()):
        return None
    _, base_digest = base or PATCH_BASES[service]
    lines = [f'FROM {IMAGE_PREFIX}{service}@{base_digest}']
    if service == 'worker':
        for source, target in WORKER_FILES.items():
            if source in changes:
                path = Path(source)
                if not path.is_file() or path.is_symlink():
                    return None
                lines.append(f'COPY {source} {target}')
        lines.extend(('ARG SOURCE_REVISION', 'ENV SOURCE_REVISION=${SOURCE_REVISION}'))
    return '\n'.join([*lines, ''])


def patch_live_worker(changes):
    if 'docker-compose.build.yml' in changes:
        return None
    player_changes = {path for path in changes if path.startswith(REFERENCE_PLAYER_SOURCE)}
    sources = changes - player_changes
    recipe = compact_dockerfile('worker', sources, base=LIVE_WORKER_PATCH_BASE)
    if not recipe:
        return None
    added = len(sources & WORKER_FILES.keys())
    if player_changes:
        dockerfile = Path(WORKER_DOCKERFILE).read_text(encoding='utf-8')
        stage = re.search(r'^FROM [^\n]+ AS reference-player\n.*?(?=^FROM )', dockerfile, re.M | re.S)
        if not stage:
            return None
        # Build the exact painter recipe from the release source and keep the installed runtime layers.
        recipe = stage[0] + recipe + 'COPY --from=reference-player /reference-player.js /opt/klipmatic/reference-player.js\n'
        added += 1
    return recipe, added


def catalog_copy_only(previous, current):
    sounds = ''.join(f'\nCOPY {path} /work/{path}' for path in SOUND_CATALOGS)
    styles = f'\nCOPY {STYLE_CATALOG} /work/{STYLE_CATALOG}'
    anchor = FONTS_COPY + sounds
    return previous.count(anchor) == 1 and current == previous.replace(anchor, anchor + styles)


def reuse_running_layers(service, changes, *, catalog_recipe=False):
    digest = RUNNING_DIGESTS.get(service)
    if not digest or changes.intersection({'.dockerignore', 'docker-compose.build.yml'}):
        return None
    start = f'FROM {IMAGE_PREFIX}{service}@{digest}'
    if service != 'worker':
        return None if any(path.startswith(UNCHANGED_CONTEXTS[service]) for path in changes) else (start + '\n', 0)
    catalogs = {*SOUND_CATALOGS, STYLE_CATALOG}
    inputs = worker_changes(changes) | (changes & catalogs)
    copies = []
    if inputs:
        if not catalog_recipe or inputs - (RUNNING_WORKER_FILES | catalogs | {WORKER_DOCKERFILE}):
            return None
        copies = sorted((inputs - {WORKER_DOCKERFILE}) | catalogs)
    if any(not Path(path).is_file() or Path(path).is_symlink() for path in copies):
        return None
    lines = [start, *(f'COPY {path} /work/{path}' for path in copies),
             'ARG SOURCE_REVISION', 'ENV SOURCE_REVISION=${SOURCE_REVISION}', '']
    return '\n'.join(lines), len(copies)


def changes_from(base_revision, revision):
    if subprocess.run(['git', 'merge-base', '--is-ancestor', base_revision, revision], check=False).returncode != 0:
        return None
    changed = subprocess.check_output([
        'git', 'diff', '--no-renames', '--name-only', '-z', base_revision, revision,
    ], encoding='utf-8')
    return set(changed.split('\0')) - {''}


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
    patched_layers = 0
    if service == 'worker':
        base_revision, base_digest = LIVE_WORKER_PATCH_BASE
        changes = changes_from(base_revision, revision)
        if changes is not None and uses_worker_recipe(revision):
            patched = patch_live_worker(changes)
            if patched:
                dockerfile, patched_layers = patched
    if dockerfile is None and service in RUNNING_DIGESTS:
        base_revision = WORKER_BASE if service == 'worker' else RUNNING_BASE
        changes = changes_from(base_revision, revision)
        if changes is not None and (service != 'worker' or uses_worker_recipe(revision)):
            catalog_recipe = False
            if service == 'worker' and WORKER_DOCKERFILE in changes:
                previous = subprocess.check_output(['git', 'show', f'{base_revision}:{WORKER_DOCKERFILE}'], text=True)
                catalog_recipe = catalog_copy_only(previous, Path(WORKER_DOCKERFILE).read_text(encoding='utf-8'))
            reused = reuse_running_layers(service, changes, catalog_recipe=catalog_recipe)
            if reused:
                dockerfile, patched_layers = reused
                base_digest = RUNNING_DIGESTS[service]
    if dockerfile is None and service in PATCH_BASES:
        base_revision, base_digest = PATCH_BASES[service]
        changes = changes_from(base_revision, revision)
        if changes is not None:
            dockerfile = compact_dockerfile(service, changes)
            if dockerfile and service == 'worker':
                if uses_worker_recipe(revision):
                    patched_layers = len(changes & WORKER_FILES.keys())
                else:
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
    print(f'Building {service} on the pinned layers from {base_revision}', flush=True)
    subprocess.run([*command, '.'], input=dockerfile, text=True, check=True)

    base_layers = image_layers(repository, f'{repository}@{base_digest}')
    release_layers = image_layers(repository, reference)
    if release_layers[:len(base_layers)] != base_layers or len(release_layers) != len(base_layers) + patched_layers:
        raise SystemExit(f'The published {service} image did not preserve its pinned layers')
    print(f'{service} reused {len(base_layers)} layers and added {patched_layers}', flush=True)


if __name__ == '__main__':
    main()
