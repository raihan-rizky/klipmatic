"""Run the deployment shell commands with a controlled SSH transport."""

import os
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import yaml
from deploy import build_release_image
from test_deploy_trigger import browser_staging_receipt, trigger


ROOT = Path(__file__).resolve().parents[2]
TESTED_COMMIT = "a" * 40
NEWER_COMMIT = "b" * 40
BASH = shutil.which("bash") or r"C:\Program Files\Git\bin\bash.exe"


def shell_path(path):
    value = Path(path).resolve().as_posix()
    return f"/{value[0].lower()}{value[2:]}" if os.name == "nt" else value


def resolve_environment(value, context):
    expression = re.fullmatch(r"\$\{\{\s*([\w.]+)\s*\}\}", value)
    if not expression:
        return value
    resolved = context
    for key in expression.group(1).split("."):
        resolved = resolved[key]
    return resolved


class CoolifyDeploymentTests(unittest.TestCase):
    def test_image_publish_can_compare_the_release_against_its_pinned_base(self):
        workflow = yaml.load((ROOT / '.github/workflows/coolify.yml').read_text(encoding='utf-8'), Loader=yaml.BaseLoader)
        steps = workflow['jobs']['images']['steps']
        checkout = next(step for step in steps if step.get('uses') == 'actions/checkout@v4')
        publish = next(step for step in steps if step.get('name') == 'Build and publish tested image')

        self.assertEqual(checkout['with'].get('fetch-depth'), '0')
        self.assertIn('python3 -m deploy.build_release_image', publish['run'])

    def test_startup_fix_only_layers_changed_worker_files_and_reuses_renderer(self):
        changes = {'apps/downloader/app/source_runtime.py', 'apps/downloader/browser-runtime/preflight.mjs'}
        worker = build_release_image.compact_dockerfile('worker', changes)
        renderer = build_release_image.compact_dockerfile('hyperframes-renderer', changes)

        self.assertRegex(worker, r'^FROM ghcr\.io/raihan-rizky/klipmatic/worker@sha256:[0-9a-f]{64}\n')
        self.assertIn('COPY apps/downloader/app/source_runtime.py /work/apps/downloader/app/source_runtime.py', worker)
        self.assertIn('COPY apps/downloader/browser-runtime/preflight.mjs /work/apps/downloader/browser-runtime/preflight.mjs', worker)
        self.assertIn('ENV SOURCE_REVISION=${SOURCE_REVISION}', worker)
        self.assertRegex(renderer, r'^FROM ghcr\.io/raihan-rizky/klipmatic/hyperframes-renderer@sha256:[0-9a-f]{64}\n$')

    def test_new_dependencies_or_renderer_inputs_require_full_builds(self):
        for path in ('apps/downloader/uv.lock', '.dockerignore', 'packages/shared/src/workerEvents.ts'):
            with self.subTest(path=path):
                self.assertIsNone(build_release_image.compact_dockerfile('worker', {path}))
                self.assertIsNone(build_release_image.compact_dockerfile('hyperframes-renderer', {path}))

    def test_swiss_and_proxy_followup_layers_only_the_changed_files_on_the_live_worker(self):
        base = build_release_image.LIVE_WORKER_PATCH_BASE
        changes = {f'apps/downloader/app/hyperframes/{module}.py'
                   for module in ('brief_planner', 'reference_review', 'storyboard', 'swiss_grid')}
        changes.update(f'apps/downloader/browser-runtime/{module}.mjs' for module in ('browser', 'proxy'))
        worker = build_release_image.compact_dockerfile('worker', changes, base=base)
        self.assertEqual(worker.splitlines()[0], f'FROM {trigger.IMAGE_PREFIX}worker@{base[1]}')
        self.assertCountEqual([line for line in worker.splitlines() if line.startswith('COPY ')],
                              [f'COPY {source} /work/{source}' for source in changes])
        for path in ('apps/downloader/Dockerfile', 'apps/downloader/browser-runtime/package-lock.json',
                     'packages/hyperframes/scripts/style-examples/render-take.ts'):
            with self.subTest(path=path):
                self.assertIsNone(build_release_image.compact_dockerfile('worker', changes | {path}, base=base))

    def test_transcription_fix_reuses_live_worker_with_one_layer(self):
        source = 'apps/downloader/app/providers/local_transcription.py'
        patched = build_release_image.patch_live_worker({source})
        self.assertIsNotNone(patched)
        recipe, layers = patched
        self.assertEqual(layers, 1)
        self.assertEqual(recipe.splitlines()[0],
                         f'FROM {trigger.IMAGE_PREFIX}worker@{build_release_image.LIVE_WORKER_PATCH_BASE[1]}')
        self.assertEqual([line for line in recipe.splitlines() if line.startswith('COPY ')],
                         [f'COPY {source} /work/{source}'])

    def test_upload_probe_fix_reuses_the_pinned_worker_layers(self):
        sources = {'apps/downloader/app/handlers/probe_asset.py', 'apps/downloader/app/queue.py'}
        patched = build_release_image.patch_live_worker(sources)

        self.assertIsNotNone(patched)
        recipe, layers = patched
        self.assertEqual(layers, len(sources))
        self.assertEqual(recipe.splitlines()[0],
                         f'FROM {trigger.IMAGE_PREFIX}worker@{build_release_image.LIVE_WORKER_PATCH_BASE[1]}')
        self.assertCountEqual([line for line in recipe.splitlines() if line.startswith('COPY ')],
                              [f'COPY {source} /work/{source}' for source in sources])

    def test_vector_contract_update_rebuilds_the_painter_on_the_same_worker_layers(self):
        contract = 'packages/hyperframes/src/layer-art.ts'
        planner = 'apps/downloader/app/hyperframes/brief_art.py'
        recipe, count = build_release_image.patch_live_worker({contract, planner})
        checked_in = (ROOT / build_release_image.WORKER_DOCKERFILE).read_text(encoding='utf-8')
        stage = checked_in.split(' AS reference-player\n', 1)[1].split('\nFROM ', 1)[0]
        self.assertIn(stage, recipe)
        self.assertIn(f'COPY {planner} /work/{planner}', recipe)
        self.assertIn('COPY --from=reference-player /reference-player.js /opt/klipmatic/reference-player.js', recipe)
        self.assertEqual(count, 2)
        self.assertIsNone(build_release_image.patch_live_worker({contract, 'apps/downloader/uv.lock'}))

    def test_whisper_release_layers_include_checkpoints_and_rebuild_the_reference_player(self):
        worker_sources = {
            'apps/downloader/app/handlers/transcribe.py',
            'apps/downloader/app/hyperframes/generation_motion.py',
            'apps/downloader/app/providers/local_transcription.py',
            'apps/downloader/app/providers/transcription.py',
            'apps/downloader/app/transcription_checkpoints.py',
            'apps/downloader/app/worker.py',
        }
        changes = worker_sources | {'packages/hyperframes/src/layer-particles.ts'}

        patched = build_release_image.patch_live_worker(changes)

        self.assertIsNotNone(patched)
        recipe, count = patched
        self.assertEqual(count, len(worker_sources) + 1)
        for source in worker_sources:
            self.assertIn(f'COPY {source} /work/{source}', recipe)
        self.assertIn('COPY --from=reference-player /reference-player.js /opt/klipmatic/reference-player.js', recipe)
        self.assertIsNone(build_release_image.patch_live_worker(changes | {'apps/downloader/uv.lock'}))

    def test_browser_cutover_preserves_worker_layers_and_updates_the_storage_probe(self):
        changes = {'apps/web/lib/browserMp4.ts', 'docker-compose.build.yml', 'packages/db/migrations/0011_client_render_cutover.sql',
                   'apps/downloader/scripts/release_smoke.py', 'apps/downloader/scripts/fixtures/browser-smoke.mp4'}
        worker = build_release_image.compact_dockerfile('worker', changes)
        for source in sorted(changes & build_release_image.WORKER_FILES.keys()):
            self.assertIn(f'COPY {source} {build_release_image.WORKER_FILES[source]}', worker)
        self.assertEqual(worker.count('\nCOPY '), 2)
        for source in ('apps/downloader/Dockerfile', 'apps/downloader/app/subprocesses.py', 'packages/hyperframes/assets/fonts.json'):
            self.assertIsNone(build_release_image.compact_dockerfile('worker', changes | {source}))

    def test_source_memory_and_luna_worker_updates_reuse_the_production_layers(self):
        changes = {
            'apps/downloader/app/browser_protocol.py',
            'apps/downloader/browser-runtime/browser.mjs',
            'apps/downloader/browser-runtime/proxy.mjs',
            'apps/downloader/browser-runtime/runner.mjs',
            'apps/downloader/browser-runtime/share-links.mjs',
            'apps/downloader/app/handlers/analyze.py',
            'apps/downloader/app/handlers/ingest.py',
            'apps/downloader/app/hyperframes/layer_generation.py',
            'apps/downloader/app/hyperframes/layer_response.py',
            'apps/downloader/app/hyperframes/draft_shots.py',
            'apps/downloader/app/hyperframes/personal_keys.py',
            'apps/downloader/app/hyperframes/metering.py',
            'apps/downloader/app/reaper.py',
            'apps/downloader/app/hyperframes/layer_modules.py',
            'apps/downloader/app/hyperframes/layer_prompt.py',
            'apps/downloader/app/media_batch.py',
            'apps/downloader/app/observability.py',
            'apps/downloader/app/session_resources.py',
            'apps/downloader/app/source_session.py',
            'apps/downloader/app/source_urls.py',
            'apps/downloader/app/worker.py',
            'apps/downloader/app/ytdlp.py',
            'apps/downloader/scripts/verify_worker_image.py',
        }
        worker = build_release_image.compact_dockerfile('worker', changes)

        self.assertIsNotNone(worker)
        self.assertEqual(build_release_image.PATCH_BASES['worker'][0], 'f5eee98acc4d81cd947a3295ad290c5a922b06f5')
        self.assertEqual(worker.splitlines()[0], (
            'FROM ghcr.io/raihan-rizky/klipmatic/worker'
            '@sha256:14ec34947a6596fba47142222877917f4620e9c1390adb8ec8fe9cfce77f8744'
        ))
        self.assertCountEqual(
            [line for line in worker.splitlines() if line.startswith('COPY ')],
            [f'COPY {source} /work/{source}'
             for source in changes],
        )

    def test_unchanged_release_images_reuse_the_installed_layers(self):
        for service, context in build_release_image.UNCHANGED_CONTEXTS.items():
            with self.subTest(service=service):
                dockerfile, count = build_release_image.reuse_running_layers(service, {'apps/web/lib/builtinMedia.ts'})
                self.assertIn(build_release_image.RUNNING_DIGESTS[service], dockerfile)
                self.assertEqual(count, 0)
                self.assertIsNone(build_release_image.reuse_running_layers(service, {context + 'Dockerfile'}))
                self.assertIsNone(build_release_image.reuse_running_layers(service, {'docker-compose.build.yml'}))

    def test_editor_only_release_updates_worker_revision_without_adding_layers(self):
        changes = {'apps/web/components/ClipEditor.tsx', 'packages/engine/src/timeline/commands.ts',
                   'packages/db/migrations/0023_clip_scene_sources.sql'}
        recipe, count = build_release_image.reuse_running_layers('worker', changes)
        self.assertEqual(recipe.splitlines(), [
            f"FROM {trigger.IMAGE_PREFIX}worker@{build_release_image.RUNNING_DIGESTS['worker']}",
            'ARG SOURCE_REVISION', 'ENV SOURCE_REVISION=${SOURCE_REVISION}',
        ])
        self.assertEqual(count, 0)
        for path in ('apps/downloader/app/worker.py', 'packages/hyperframes/assets/fonts.json',
                     'apps/downloader/Dockerfile', 'docker-compose.build.yml', '.dockerignore'):
            with self.subTest(path=path):
                self.assertIsNone(build_release_image.reuse_running_layers('worker', changes | {path}))

    def test_reuse_current_worker_layers_only_for_approved_recipe_and_files(self):
        old = build_release_image.FONTS_COPY + '\n' + ''.join(
            f'COPY {file} /work/{file}\n' for file in build_release_image.SOUND_CATALOGS)
        new = old + f'COPY {build_release_image.STYLE_CATALOG} /work/{build_release_image.STYLE_CATALOG}\n'
        changed = {build_release_image.WORKER_DOCKERFILE, 'apps/downloader/app/hyperframes/sound_cues.py'}
        self.assertTrue(build_release_image.catalog_copy_only(old, new))
        self.assertFalse(build_release_image.catalog_copy_only(old, new + 'RUN uv sync\n'))
        self.assertIsNone(build_release_image.reuse_running_layers('worker', changed))
        self.assertIsNone(build_release_image.reuse_running_layers(
            'worker', changed | {'apps/downloader/uv.lock'}, catalog_recipe=True))
        dockerfile, count = build_release_image.reuse_running_layers('worker', changed, catalog_recipe=True)
        self.assertEqual(count, 4)
        self.assertIn('COPY apps/downloader/app/hyperframes/sound_cues.py', dockerfile)
        self.assertIn('COPY packages/hyperframes/assets/kenney-sounds.json', dockerfile)

    def test_worker_layer_reuse_requires_the_expected_bake_recipe(self):
        worker = {'context': '.', 'dockerfile': 'apps/downloader/Dockerfile', 'args': {'SOURCE_REVISION': TESTED_COMMIT},
                  'tags': [f'{trigger.IMAGE_PREFIX}worker:{TESTED_COMMIT}']}
        for recipe, expected in ((worker, True), ({**worker, 'args': {**worker['args'], 'WORKER_BASE': 'other'}}, False)):
            with patch.object(build_release_image.subprocess, 'check_output', return_value=json.dumps({'target': {'worker': recipe}})):
                self.assertEqual(build_release_image.uses_worker_recipe(TESTED_COMMIT), expected)

    def test_worker_release_contains_the_brief_planner_and_local_styles(self):
        catalog = "packages/hyperframes/assets/luna-profiles.json"
        new = (ROOT / build_release_image.WORKER_DOCKERFILE).read_text(encoding="utf-8")
        old = new.replace(f"COPY {catalog} /work/{catalog}\n", "")
        self.assertTrue(build_release_image.catalog_copy_only(old, new))
        self.assertFalse(build_release_image.catalog_copy_only(old, new + "RUN uv sync\n"))
        changes = {catalog, build_release_image.WORKER_DOCKERFILE}
        changes.update(f"apps/downloader/app/hyperframes/{name}.py" for name in
                       ("brief_art", "brief_planner", "brief_profiles", "layer_response", "draft_shots", "personal_keys", "sound_cues"))
        recipe, _ = build_release_image.reuse_running_layers("worker", changes, catalog_recipe=True)
        for source in changes - {build_release_image.WORKER_DOCKERFILE}:
            self.assertIn(f"COPY {source} /work/{source}\n", recipe)
        self.assertIsNone(build_release_image.reuse_running_layers(
            "worker", changes | {"apps/downloader/pyproject.toml"}, catalog_recipe=True))

    def test_release_check_ref_can_enter_staging_and_only_main_can_deploy(self):
        data = yaml.load((ROOT / ".github/workflows/coolify.yml").read_text(encoding="utf-8"), Loader=yaml.BaseLoader)
        self.assertIn("release-check/**", data["on"]["workflow_run"]["branches"])
        self.assertEqual(data["on"]["push"]["branches"], ["candidate-check/**"])
        jobs = data["jobs"]
        self.assertIn("github.event_name == 'push' && startsWith(github.ref, 'refs/heads/candidate-check/')", jobs["images"]["if"])
        self.assertEqual(jobs["staging-smoke"]["needs"], "images")
        self.assertEqual(jobs["deploy"]["needs"], ["images", "staging-smoke"])
        self.assertIn("head_branch == 'main'", jobs["deploy"]["if"])
        self.assertIn("github.event_name == 'workflow_run'", jobs["deploy"]["if"])
        self.assertIn("needs.staging-smoke.outputs.revision", jobs["deploy"]["if"])
        steps = jobs["deploy"]["steps"]
        verify = next(index for index, step in enumerate(steps) if "--verify-staging" in step.get("run", ""))
        production = next(index for index, step in enumerate(steps) if "DEPLOY_KEY" in step.get("env", {}))
        self.assertLess(verify, production)
        self.assertIn("staging_realtime", steps[verify]["run"])
        self.assertIn('test "$GITHUB_SHA" = "$DEPLOY_COMMIT"', steps[verify]["run"])
        self.assertIn('test "$GITHUB_REF" = refs/heads/main', steps[verify]["run"])
        qualification = next(step for step in jobs["staging-smoke"]["steps"] if step.get("id") == "qualification")
        self.assertIn("staging_realtime", qualification["run"])
        upload = next(step for step in jobs["staging-smoke"]["steps"] if "upload-artifact" in step.get("uses", ""))
        self.assertIn("realtime.json", upload["with"]["path"])

    def test_renderer_is_available_only_for_isolated_staging_reference(self):
        runtime = yaml.safe_load((ROOT / "docker-compose.production.yml").read_text(encoding="utf-8"))
        overlay = yaml.safe_load((ROOT / "deploy/docker-compose.staging-compat.yml").read_text(encoding="utf-8"))
        self.assertFalse(any(name.startswith('hyperframes-renderer') for name in runtime['services']))
        renderer = overlay['services']['hyperframes-renderer']
        self.assertEqual(set(overlay['services']), {'hyperframes-renderer'})
        self.assertEqual(renderer['networks'], ['legacy-reference'])
        self.assertTrue(overlay['networks']['legacy-reference']['internal'])
        self.assertTrue(renderer['read_only'])
        self.assertFalse(renderer.get('ports'))
        self.assertEqual(renderer['cap_drop'], ['ALL'])

    def test_staging_projects_isolate_ports_network_and_volumes(self):
        class ComposeLoader(yaml.SafeLoader):
            pass

        ComposeLoader.add_constructor("!reset", lambda loader, node: loader.construct_sequence(node))
        ComposeLoader.add_constructor("!override", lambda loader, node: loader.construct_mapping(node))
        overlay_path = ROOT / "deploy/docker-compose.staging.yml"
        overlay = yaml.load(overlay_path.read_text(encoding="utf-8"), Loader=ComposeLoader)
        production = yaml.safe_load((ROOT / "docker-compose.production.yml").read_text(encoding="utf-8"))
        self.assertEqual(overlay["networks"]["default"], {"internal": True})
        for service, spec in production["services"].items():
            if spec.get("ports"):
                self.assertEqual(overlay["services"][service]["ports"], [], service)
        volumes = dict(production["volumes"])
        self.assertEqual(volumes.pop("video-key-handoff"), {
            "driver": "local",
            "driver_opts": {"type": "tmpfs", "device": "tmpfs",
                            "o": "size=4m,uid=1000,gid=1000,mode=0770,nosuid,nodev,noexec"},
        })
        for volume in volumes.values():
            self.assertIsNone(volume)
        self.assertEqual({name: entry["environment"]["R2_BUCKET"] for name, entry in overlay["services"].items()
                          if "R2_BUCKET" in entry.get("environment", {})},
                         {name: "${COMPOSE_PROJECT_NAME}-smoke" for name in
                          ("web", "worker", "hyperframes-worker", "storage-init")})

    def test_staging_preserves_private_binds_for_the_capability_restricted_worker(self):
        production = yaml.safe_load((ROOT / "docker-compose.production.yml").read_text(encoding="utf-8"))
        overlay = yaml.load((ROOT / "deploy/docker-compose.staging.yml").read_text(encoding="utf-8"), Loader=yaml.BaseLoader)
        launcher = (ROOT / "deploy/run-staging-check.sh").read_text(encoding="utf-8")
        self.assertEqual(production["services"]["worker"]["cap_drop"], ["ALL"])
        self.assertEqual(overlay["services"]["worker"]["env_file"], [])
        self.assertIn("umask 077", launcher)
        ownership = launcher.index("--cap-add CHOWN")
        preflight = launcher.index("validate_source_runtime(check_capacity=False)")
        startup = launcher.index("up -d --wait")
        self.assertLess(ownership, preflight)
        self.assertLess(preflight, startup)
        provisioning = launcher[ownership:preflight]
        self.assertIn("source=$CLIPROXY_SESSION_CONFIG_HOST_PATH,target=/source.json", provisioning)
        self.assertIn("source=$HYPERFRAMES_9ROUTER_ENV_FILE,target=/router.env", provisioning)

    def staging_report(self, directory, deployment, storage_exit=0, browser_exit=0, realtime_exit=0):
        launcher = (ROOT / "deploy/run-staging-check.sh").read_text(encoding="utf-8")
        report_script = launcher.split('> "$work/report.json" <<\'PY\'\n', 1)[1].split("\nPY\n", 1)[0]
        return subprocess.run([sys.executable, "-c", report_script, TESTED_COMMIT, deployment,
                               directory, str(storage_exit), str(browser_exit), 'browser-only', str(realtime_exit)],
                              text=True, capture_output=True, cwd=ROOT, timeout=15)

    def test_staging_storage_timeout_receipt_keeps_the_last_stage_and_probe_job(self):
        fixture = browser_staging_receipt(TESTED_COMMIT)["smoke"]
        stage = {**fixture, "event": "release_smoke.stage", "stage": "probe_asset.job",
                 "job_ids": {"probe_asset": fixture['probe_job_id']}}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "images.json").write_text("{}", encoding="utf-8")
            (root / "smoke.json").write_text("", encoding="utf-8")
            (root / "smoke.log").write_text(json.dumps(stage) + "\n", encoding="utf-8")
            result = self.staging_report(directory, stage['deployment_id'], storage_exit=124)
        self.assertEqual(result.returncode, 1, result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(report["status"], "failed")
        self.assertEqual(report["smoke"]["stage"], stage["stage"])
        self.assertEqual(report["smoke"]["probe_job_id"], fixture['probe_job_id'])

    def test_staging_receipt_depends_on_the_saved_mp4_row_and_no_render_jobs(self):
        fixture = browser_staging_receipt(TESTED_COMMIT)
        expected = fixture['smoke']
        deployment = expected['deployment_id']
        browser = {key: expected[key] for key in ('export_id', 'sha256', 'width', 'height', 'frame_count')}
        browser['bytes'] = 876
        browser['recovery'] = {'layer_count': 48, 'frame_count': 900, 'server_render_jobs': 0}
        saved = {'sha256': browser['sha256'], 'bytes': browser['bytes']}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'images.json').write_text(json.dumps(fixture['images']), encoding='utf-8')
            (root / 'smoke.json').write_text(json.dumps({**expected, 'stage': 'browser_storage.verify',
                'fixture_sha256': trigger.BROWSER_FIXTURE_SHA, 'job_ids': {'probe_asset': expected['probe_job_id']}}), encoding='utf-8')
            (root / 'smoke.log').write_text('', encoding='utf-8')
            (root / 'browser.json').write_text(json.dumps(browser), encoding='utf-8')
            realtime = {
                'revision': TESTED_COMMIT, 'deployment_id': deployment,
                'status': 'passed', 'stage': 'editor_ready', 'job_id': expected['probe_job_id'],
                'project_id': expected['export_id'],
            }
            evidence = root / 'realtime.json'
            evidence.write_text(json.dumps(realtime), encoding='utf-8')
            for assets, jobs, code in (([saved], 0, 0), ([], 0, 1), ([saved], 1, 1), ([{**saved, 'sha256': 'a' * 64}], 0, 1)):
                with self.subTest(assets=assets, jobs=jobs):
                    (root / 'browser-db.json').write_text(json.dumps({'server_render_jobs': jobs, 'saved_assets': assets}), encoding='utf-8')
                    result = self.staging_report(directory, deployment)
                    self.assertEqual(result.returncode, code, result.stderr)
                    if code == 0:
                        self.assertEqual(trigger.verify_staging(json.loads(result.stdout), TESTED_COMMIT, minimum_version=2), fixture['images'])
            (root / 'browser-db.json').write_text(json.dumps({'server_render_jobs': 0, 'saved_assets': [saved]}), encoding='utf-8')
            failures = (None, {'status': 'failed'}, {'revision': NEWER_COMMIT},
                        {'deployment_id': 'klipmatic-stage-another'}, {'job_id': None})
            for change in failures:
                with self.subTest(realtime=change):
                    if change is None:
                        evidence.unlink()
                    else:
                        evidence.write_text(json.dumps({**realtime, **change}), encoding='utf-8')
                    result = self.staging_report(directory, deployment)
                    self.assertEqual(result.returncode, 1, result.stderr)
                    self.assertEqual(json.loads(result.stdout)['smoke']['stage'], 'realtime.verify')
            evidence.write_text(json.dumps(realtime), encoding='utf-8')
            self.assertEqual(self.staging_report(directory, deployment, realtime_exit=124).returncode, 1)
            (root / 'browser.json').write_text(json.dumps({**browser, 'recovery': {**browser['recovery'], 'frame_count': 899}}), encoding='utf-8')
            self.assertEqual(self.staging_report(directory, deployment).returncode, 1)
            (root / 'browser.json').write_text('', encoding='utf-8')
            result = self.staging_report(directory, deployment, browser_exit=124)
            self.assertEqual(result.returncode, 1, result.stderr)
            self.assertEqual(json.loads(result.stdout)['smoke']['probe_job_id'], expected['probe_job_id'])

    def run_deployment(self, ssh_exit_code):
        workflow_file = ROOT / ".github/workflows/coolify.yml"
        self.assertTrue(workflow_file.is_file(), "Klipmatic needs its separate Coolify workflow")
        workflow = yaml.load(workflow_file.read_text(encoding="utf-8"), Loader=yaml.BaseLoader)
        deployment_step = next(
            step for step in workflow["jobs"]["deploy"]["steps"]
            if "DEPLOY_KEY" in step.get("env", {})
        )
        context = {
            "github": {
                "sha": NEWER_COMMIT,
                "actor": "deployment-test",
                "event": {"workflow_run": {"head_sha": TESTED_COMMIT}},
            },
            "secrets": {"VPS_DEPLOY_KEY": "test-key", "VPS_KNOWN_HOSTS": "test-known-host", "GITHUB_TOKEN": "test_registry_token_123456789"},
            "vars": {"VPS_HOST": "example.invalid", "VPS_PORT": "29922"},
        }
        with tempfile.TemporaryDirectory() as directory:
            capture = Path(directory) / "submitted-commit"
            staging = Path(directory) / "staging"
            staging.mkdir()
            (staging / "report.json").write_text(json.dumps(browser_staging_receipt(TESTED_COMMIT)), encoding="utf-8")
            environment = {
                **os.environ,
                **{key: resolve_environment(value, context) for key, value in deployment_step["env"].items()},
                "RUNNER_TEMP": shell_path(directory),
                "DEPLOY_CAPTURE_FILE": shell_path(capture),
                "TEST_SSH_EXIT_CODE": str(ssh_exit_code),
            }
            transport = '''ssh() {
                cat > "$DEPLOY_CAPTURE_FILE"
                return "$TEST_SSH_EXIT_CODE"
            }
            '''
            if os.name == "nt":
                transport += 'python3() { python "$@"; }\n'
            result = subprocess.run(
                [BASH, "-c", transport + deployment_step["run"]],
                cwd=directory, env=environment, capture_output=True, text=True, timeout=60,
            )
            submitted = capture.read_text(encoding="utf-8") if capture.exists() else None
            credentials_remaining = list(Path(directory).glob("klipmatic-ssh.*"))
            return result, submitted, credentials_remaining

    def test_ssh_command_submits_the_tested_commit(self):
        result, submitted, credentials_remaining = self.run_deployment(0)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(submitted), {"commit": TESTED_COMMIT, "registry_user": "deployment-test",
                                                "registry_token": "test_registry_token_123456789",
                                                "staging": browser_staging_receipt(TESTED_COMMIT)})
        self.assertNotIn("test_registry_token_123456789", result.stdout + result.stderr)
        self.assertEqual(credentials_remaining, [])

    def test_failed_remote_deployment_fails_the_job_and_removes_credentials(self):
        result, submitted, credentials_remaining = self.run_deployment(23)
        self.assertEqual(result.returncode, 23, result.stderr)
        self.assertEqual(json.loads(submitted)["commit"], TESTED_COMMIT)
        self.assertEqual(credentials_remaining, [])


if __name__ == "__main__":
    unittest.main()
