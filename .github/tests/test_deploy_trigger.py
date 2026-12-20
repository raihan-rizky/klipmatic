"""Deployment input cannot choose commands, image namespaces, or stale commits."""
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import unittest
from urllib.error import HTTPError
import yaml
from unittest.mock import Mock, patch
from copy import deepcopy

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('trigger', ROOT / 'deploy/trigger.py')
trigger = importlib.util.module_from_spec(spec)
spec.loader.exec_module(trigger)


def staging_receipt(commit):
    return {
        "revision": commit, "status": "passed",
        "images": {
            service: {"image": f"{trigger.IMAGE_PREFIX}{service}:{commit}", "id": "sha256:" + "1" * 64,
                      "digest": f"{trigger.IMAGE_PREFIX}{service}@sha256:" + "2" * 64}
            for service in trigger.LEGACY_SERVICES
        },
        "smoke": {"revision": commit, "status": "passed", "stage": "hyperframes_export.verify",
                  "deployment_id": "klipmatic-stage-test",
                  "job_ids": {"probe_asset": "d8554587-513f-4149-a0ab-dd5f01bacd2f",
                              "hyperframes_export": "70c17743-c100-4bab-a480-dfa2c2e55c47"}},
    }


def browser_staging_receipt(commit, profile='browser-only'):
    receipt = staging_receipt(commit)
    receipt.update(schema_version=2, profile=profile)
    if profile == 'browser-only':
        del receipt['images']['hyperframes-renderer']
    receipt['smoke'] = dict(revision=commit, status='passed', stage='browser_export.verify',
                            deployment_id='klipmatic-stage-test', server_render_jobs=0, width=1080, height=1920,
                            frame_count=300, sha256='b' * 64, probe_job_id='d8554585-513f-4149-a0ab-dd5f01bacd2f',
                            export_id='70c17747-2460-4a1f-aee7-34fb5af6a04e')
    return receipt


class TriggerTests(unittest.TestCase):
    @patch.object(trigger.time, 'sleep')
    @patch.object(trigger.subprocess, 'check_output')
    def test_web_identity_retries_only_a_timed_out_read(self, read, sleep):
        container, revision = '1' * 64, 'a' * 40
        timeout = subprocess.TimeoutExpired('docker ps', 20)
        read.side_effect = [timeout, f'{container} {revision}\n']
        self.assertEqual(trigger.web_identity('app'), (container, revision))
        self.assertEqual([call.kwargs['timeout'] for call in read.call_args_list], [20, 60])
        sleep.assert_called_once()
        read.side_effect = [timeout, timeout]
        with self.assertRaises(subprocess.TimeoutExpired):
            trigger.web_identity('app')

    @patch.object(trigger.subprocess, 'check_output')
    def test_web_identity_requires_one_container_and_a_valid_revision(self, read):
        row = '1' * 64 + ' ' + 'a' * 40 + '\n'
        for output, expected in [('', (None, None)), (row * 2, (None, None)),
                                 ('1' * 64 + ' bad\n', ('1' * 64, None))]:
            read.return_value = output
            self.assertEqual(trigger.web_identity('app'), expected)

    def test_browser_receipt_requires_playable_output_and_zero_server_render_jobs(self):
        commit = 'a' * 40
        receipt = browser_staging_receipt(commit)
        self.assertEqual(set(trigger.verify_staging(receipt, commit, minimum_version=2)), set(trigger.SERVICES))
        for field, value in [('server_render_jobs', 1), ('server_render_jobs', False), ('frame_count', 299),
                             ('sha256', ''), ('revision', 'c' * 40)]:
            with self.subTest(field=field, value=value), self.assertRaises(SystemExit):
                trigger.verify_staging({**receipt, 'smoke': {**receipt['smoke'], field: value}}, commit)

    def test_browser_receipt_requires_the_exact_profile_and_image_set(self):
        commit = 'a' * 40
        receipt = browser_staging_receipt(commit)
        compatible = browser_staging_receipt(commit, 'browser-compat')
        self.assertEqual(set(trigger.verify_staging(compatible, commit)), set(trigger.LEGACY_SERVICES))
        missing = deepcopy(receipt)
        del missing['images']['web']
        extra = {**compatible, 'profile': 'browser-only'}
        wrong_image = deepcopy(receipt)
        wrong_image['images']['worker']['image'] = f'{trigger.IMAGE_PREFIX}worker:' + 'c' * 40
        for invalid in (missing, extra, wrong_image, {**receipt, 'profile': 'renderer-2'}):
            with self.subTest(profile=invalid['profile']), self.assertRaises(SystemExit):
                trigger.verify_staging(invalid, commit)
        with self.assertRaises(SystemExit):
            trigger.verify_staging(receipt, 'b' * 40)

    @patch.object(trigger, 'pull_images')
    @patch.object(trigger, 'load_config', return_value={'application_uuid': 'application', 'token': 'fixture',
                                                        'minimum_receipt_version': 2})
    def test_post_cutover_host_rejects_legacy_evidence_before_pulling(self, _config, pull):
        with self.assertRaisesRegex(SystemExit, 'Successful staging evidence'):
            trigger.deploy(self.request())
        pull.assert_not_called()

    @patch.object(trigger, 'pull_images', side_effect=SystemExit('Unexpected image pull'))
    @patch.object(trigger, 'web_identity', return_value=(None, None))
    @patch.object(trigger, 'prune_release_images')
    @patch.object(trigger, 'load_config', return_value={'application_uuid': 'application', 'token': 'fixture'})
    def test_browser_cutover_requires_the_host_receipt_minimum_before_pulling(self, _config, _prune, _web, pull):
        for profile in ('browser-compat', 'browser-only'):
            with self.subTest(profile=profile), self.assertRaisesRegex(SystemExit, 'receipt minimum to version 2'):
                trigger.deploy(self.request(staging=browser_staging_receipt('a' * 40, profile)))
        pull.assert_not_called()

    def test_failed_release_after_cutover_does_not_restore_legacy_claimers(self):
        commit = 'a' * 40
        config = {'application_uuid': 'application', 'token': 'fixture', 'minimum_receipt_version': 2}
        restore = Mock()
        with patch.multiple(trigger, load_config=Mock(return_value=config), prune_release_images=Mock(), pull_images=Mock(),
                            check_main=Mock(), web_identity=Mock(return_value=('1' * 64, 'b' * 40)), claimer_ids=Mock(return_value=[]),
                            drain_claimers=Mock(), configure_release=Mock(), api=Mock(return_value={'deployments': [{'deployment_uuid': 'test'}]}),
                            wait_deployment=Mock(return_value={'status': 'failed'}), browser_cutover_applied=Mock(return_value=True),
                            restore_claimers=restore):
            for profile in ('browser-compat', 'browser-only'):
                with self.subTest(profile=profile), self.assertRaisesRegex(SystemExit, 'Coolify deployment failed'):
                    trigger.deploy(self.request(staging=browser_staging_receipt(commit, profile)))
        restore.assert_not_called()

    def test_storage_smoke_cannot_qualify_a_release_with_paused_exports(self):
        commit = 'a' * 40
        config = {'application_uuid': 'application', 'token': 'fixture', 'minimum_receipt_version': 2}
        smoke = Mock(return_value={'status': 'passed'})
        api = Mock(return_value={'deployments': [{'deployment_uuid': 'test'}]})
        with patch.multiple(trigger, load_config=Mock(return_value=config), prune_release_images=Mock(), pull_images=Mock(),
                            check_main=Mock(), web_identity=Mock(return_value=('1' * 64, commit)), claimer_ids=Mock(return_value=[]),
                            drain_claimers=Mock(), api=api,
                            wait_deployment=Mock(return_value={'status': 'finished', 'commit': commit}), wait_for_web=Mock(),
                            run_release_smoke=smoke), patch.object(trigger.subprocess, 'check_output', return_value='paused'):
            with self.assertRaisesRegex(SystemExit, 'web export mode'):
                trigger.deploy(self.request(staging=browser_staging_receipt(commit)))
        smoke.assert_not_called()
        env = api.call_args_list[1].args[2]['data']
        self.assertIn(('HYPERFRAMES_EXPORT_MODE', 'browser'), [(setting['key'], setting['value']) for setting in env])


    def request(self, **changes):
        return {'commit': 'a' * 40, 'registry_user': 'owner',
                'registry_token': 'ghs_' + 'x' * 40, 'staging': staging_receipt('a' * 40), **changes}

    def test_accepts_short_lived_registry_credentials(self):
        request = self.request()
        self.assertEqual(trigger.read_request(io.StringIO(json.dumps(request))), request)

    def test_accepts_opaque_registry_token_formats_without_shell_interpolation(self):
        request = self.request(registry_token='v2.ABCdef123-456+789/opaque=token')
        self.assertEqual(trigger.read_request(io.StringIO(json.dumps(request))), request)

    def test_rejects_commands_unexpected_fields_and_malformed_credentials(self):
        for changes in ({'commit': 'main; touch /tmp/bad'}, {'registry_user': '--config'},
                        {'registry_token': 'token\nother'}, {'image': 'untrusted/image'},
                        {'app_id': 'unrelated'}, {'command': 'worker-shell'}):
            with self.subTest(changes=changes), self.assertRaises(SystemExit):
                trigger.read_request(io.StringIO(json.dumps(self.request(**changes))))

    def test_deploy_requires_exact_staging_receipt(self):
        good = self.request()
        missing = {key: value for key, value in good.items() if key != "staging"}
        failed = self.request(staging={**good["staging"], "status": "failed"})
        mismatched = self.request(staging=staging_receipt("b" * 40))
        wrong_smoke = self.request()
        wrong_smoke["staging"]["smoke"]["revision"] = "b" * 40
        wrong_digest = self.request()
        wrong_digest["staging"]["images"]["worker"]["digest"] = "untrusted/worker@sha256:" + "b" * 64
        for request in (missing, failed, mismatched, wrong_smoke, wrong_digest):
            with self.subTest(request=request["staging"]["status"] if "staging" in request else "missing"):
                with self.assertRaises(SystemExit):
                    trigger.read_request(io.StringIO(json.dumps(request)))
        self.assertEqual(trigger.read_request(io.StringIO(json.dumps(good))), good)

    @patch.object(trigger.subprocess, 'check_output', return_value='b' * 40 + '\trefs/heads/main\n')
    def test_rejects_superseded_commit(self, _):
        with self.assertRaisesRegex(SystemExit, 'superseded'):
            trigger.check_main('a' * 40)

    def test_waits_for_both_smoke_claimers_to_report_capacity(self):
        observations = [subprocess.TimeoutExpired([], 10), 'hyperframes_export\n',
                        'hyperframes_export\nprobe_asset\n']
        with patch.object(trigger, 'container_ids', return_value=['1' * 64]), \
             patch.object(trigger.subprocess, 'check_output', side_effect=observations) as query, \
             patch.object(trigger.time, 'sleep') as wait:
            self.assertTrue(trigger.wait_for_smoke_claimers('application'))

        self.assertEqual(query.call_count, 3)
        self.assertEqual(wait.call_count, 2)

    def test_smoke_timeout_waiting_for_claimers_does_not_enqueue_fixtures(self):
        commit = 'a' * 40
        elapsed = 0

        def advance(seconds):
            nonlocal elapsed
            elapsed += seconds

        with patch.object(trigger, 'SMOKE_DEADLINE', 12), \
             patch.object(trigger, 'container_ids', return_value=['1' * 64]), \
             patch.object(trigger, 'container_revision', return_value=commit), \
             patch.object(trigger.subprocess, 'check_output', return_value='hyperframes_export\n'), \
             patch.object(trigger.time, 'monotonic', side_effect=lambda: elapsed), \
             patch.object(trigger.time, 'sleep', side_effect=advance), \
             patch.object(trigger.subprocess, 'run', return_value=subprocess.CompletedProcess([], 124, '', '')) as run:
            report = trigger.run_release_smoke('application', commit, 'live-deployment')

        self.assertEqual(report['stage'], 'worker_readiness')
        self.assertEqual(report['status'], 'failed')
        self.assertEqual(report['job_ids'], {})
        self.assertEqual(elapsed, 12)
        run.assert_not_called()

    def test_live_smoke_uses_fixed_command_and_reports_failures_with_last_stage(self):
        commit = "a" * 40
        deployment = "live-deployment"
        report = {**staging_receipt(commit)["smoke"], "status": "failed", "deployment_id": deployment}
        stage = json.dumps({**report, "event": "release_smoke.stage"})
        failed = subprocess.CompletedProcess([], 1, stdout=json.dumps(report), stderr=stage)
        hung = subprocess.TimeoutExpired([], 310, stderr=stage.encode())
        with patch.object(trigger, "container_ids", return_value=["1" * 64]), \
             patch.object(trigger, "wait_for_smoke_claimers", return_value=True), \
             patch.object(trigger, "container_revision", return_value=commit), \
             patch.object(trigger.subprocess, "run", side_effect=[failed, hung]) as run:
            for _ in range(2):
                result = trigger.run_release_smoke("application", commit, deployment)
                self.assertEqual(result["status"], "failed")
                self.assertEqual(result["stage"], "hyperframes_export.verify")
                self.assertEqual(result["job_ids"], report["job_ids"])
        argv = run.call_args.args[0]
        self.assertEqual(argv, ["docker", "exec", "1" * 64, "timeout", "--kill-after=5s", "300s", "uv",
                                "run", "--no-sync", "python", "-m", "scripts.release_smoke",
                                "--revision", commit, "--deployment-id", deployment])
        self.assertEqual(run.call_args.kwargs["timeout"], 310)

    def test_failed_live_smoke_reports_active_revision(self):
        commit = "a" * 40
        smoke_failure = {**staging_receipt(commit)["smoke"], "status": "failed"}
        self.check_deployment(commit, smoke_failure=smoke_failure)

    def test_successful_live_smoke_releases_the_previous_image_set(self):
        self.check_deployment("a" * 40)

    def test_image_cleanup_only_removes_obsolete_unused_release_tags(self):
        live, staged, old = [letter * 40 for letter in "abc"]
        digest = "sha256:" + "1" * 64
        old_web, old_worker, old_edge = [trigger.IMAGE_PREFIX + service for service in ("web", "worker", "edge")]
        live_id, staged_id, old_web_id, old_worker_id, old_edge_id = ["sha256:" + char * 64 for char in "23456"]
        inventory = "\n".join((
            f"{old_web} {live} {digest} {live_id}",
            f"{old_worker} {staged} {digest} {staged_id}",
            f"{old_web} {old} {digest} {old_web_id}",
            f"{old_worker} {old} {digest} {old_worker_id}",
            f"{old_edge} {old} {digest} {old_edge_id}",
            f"{old_edge} {'d' * 40} <none> {old_edge_id}",
            f"{old_web} latest {digest} {old_web_id}",
            f"{trigger.IMAGE_PREFIX}custom {old} {digest} {old_web_id}",
            f"ghcr.io/another-project/web {old} {digest} {old_web_id}",
        ))
        attached = f"{old_worker_id} other-tag\n{live_id} {old_edge}:{old}"
        with patch.object(trigger.subprocess, "check_output", side_effect=[inventory, "stopped\nrunning", attached]) as inspect, \
             patch.object(trigger.subprocess, "run") as remove:
            self.assertTrue(trigger.prune_release_images(live, staged))

        self.assertIn("--all", inspect.call_args_list[1].args[0])
        self.assertEqual(inspect.call_args_list[2].args[0][-2:], ["stopped", "running"])
        self.assertEqual(remove.call_args.args[0], ["docker", "image", "rm", "--no-prune", f"{old_web}:{old}"])

    def test_image_cleanup_skips_removal_if_live_or_container_inventory_is_unknown(self):
        revision = "a" * 40
        inventory = f"{trigger.IMAGE_PREFIX}web {'b' * 40} sha256:{'1' * 64} sha256:{'2' * 64}"
        with patch.object(trigger.subprocess, "check_output", side_effect=[inventory, OSError("Docker unavailable")]) as inspect, \
             patch.object(trigger.subprocess, "run") as remove:
            self.assertFalse(trigger.prune_release_images(None, revision))
            inspect.assert_not_called()
            self.assertFalse(trigger.prune_release_images(revision))
            remove.assert_not_called()

    def test_trigger_waits_for_scoped_claimer_exit(self):
        old_python, old_hyperframes = "1" * 64, "2" * 64
        with patch.object(trigger.subprocess, "check_output", side_effect=[old_python, old_hyperframes, "", ""]) as ids, \
             patch.object(trigger.subprocess, "run") as stop:
            previous = trigger.claimer_ids("application")
            trigger.drain_claimers("application", previous)
        self.assertEqual(stop.call_args.args[0], ["docker", "stop", "--time", "960", old_python, old_hyperframes])
        for call in ids.call_args_list:
            self.assertIn("label=com.docker.compose.project=application", call.args[0])
            self.assertTrue(any(f"label=com.docker.compose.service={service}" in call.args[0]
                                for service in ("worker", "hyperframes-worker")))
        with patch.object(trigger.subprocess, "run"), patch.object(trigger, "claimer_ids", return_value=[old_hyperframes]):
            with self.assertRaisesRegex(SystemExit, "claimers"):
                trigger.drain_claimers("application", [old_python, old_hyperframes])

    def test_failed_switch_recovers_only_previous_claimers(self):
        self.check_deployment("a" * 40, switch_status="failed")

    def test_rejected_trigger_request_recovers_only_previous_claimers(self):
        self.check_deployment("a" * 40, switch_status="rejected")

    def test_renderer_build_copies_shared_event_source(self):
        dockerfile = (ROOT / "apps/hyperframes-renderer/Dockerfile").read_text(encoding="utf-8")
        copy = dockerfile.index("COPY packages/shared")
        self.assertLess(copy, dockerfile.index("RUN ./node_modules/.bin/esbuild"))

    def check_deployment(self, commit, *, switch_status="finished", smoke_failure=None):
        prior = "b" * 40
        events = Mock()
        live = ("4" * 64, commit) if switch_status == "finished" else ("3" * 64, prior)
        events.web.side_effect = [("3" * 64, prior), ("3" * 64, prior), live, live]
        events.claimers.side_effect = [["1" * 64, "2" * 64], []]
        events.wait.return_value = {"commit": commit, "status": switch_status}
        events.api.return_value = {"deployments": [{"deployment_uuid": "deployment"}]}
        if switch_status == "rejected":
            events.api.side_effect = HTTPError("http://localhost/deploy", 422, "unconfirmed input", None, None)
        events.smoke.return_value = smoke_failure or staging_receipt(commit)["smoke"]
        config = {"token": "api-token", "application_uuid": "application"}
        with patch.multiple(trigger, load_config=Mock(return_value=config), check_main=events.check,
                            prune_release_images=events.retention, pull_images=events.pull,
                            web_identity=events.web, claimer_ids=events.claimers,
                            drain_claimers=events.drain, configure_release=events.configure,
                            api=events.api, wait_deployment=events.wait, wait_for_web=events.health,
                            run_release_smoke=events.smoke), patch.object(trigger.subprocess, "run") as start:
            if switch_status == "rejected":
                expected = "Coolify rejected the deployment request"
            elif switch_status == "failed":
                expected = "Coolify deployment failed"
            elif smoke_failure:
                expected = f"active revision {commit}.*hyperframes_export.verify"
            else:
                expected = None
            if expected:
                with self.assertRaisesRegex(SystemExit, expected):
                    trigger.deploy(self.request())
            else:
                trigger.deploy(self.request())
        names = [call[0] for call in events.mock_calls]
        self.assertLess(names.index("retention"), names.index("pull"))
        self.assertEqual(events.retention.call_args_list[0].args, (prior, commit))
        if expected:
            events.retention.assert_called_once()
        else:
            self.assertEqual(names[-1], "retention")
            self.assertEqual(events.retention.call_args_list[1].args, (commit,))
        self.assertLess(names.index("pull"), names.index("drain"))
        self.assertLess(names.index("drain"), names.index("configure"))
        self.assertEqual(events.configure.call_args_list[0].args, ("api-token", "application", commit))
        if switch_status == "finished":
            self.assertLess(names.index("health"), names.index("smoke"))
            start.assert_not_called()
        else:
            self.assertEqual(events.configure.call_args_list[1].args, ("api-token", "application", prior))
            self.assertEqual(start.call_args.args[0], ["docker", "start", "1" * 64, "2" * 64])
            events.smoke.assert_not_called()


    def test_hyperframes_workers_are_released_with_private_runtime_credentials(self):
        def load(name):
            return yaml.safe_load((ROOT / name).read_text(encoding="utf-8"))

        runtime = load("docker-compose.production.yml")
        services = runtime["services"]
        builds = load("docker-compose.build.yml")["services"]
        matrix = load(".github/workflows/coolify.yml")["jobs"]["images"]["strategy"]["matrix"]["service"]
        published = {name for name, service in services.items() if service['image'].startswith(trigger.IMAGE_PREFIX)}
        self.assertEqual(published, set(trigger.SERVICES))
        self.assertEqual(set(builds), published)
        self.assertEqual(set(matrix), published)
        coordinator = services['hyperframes-worker']
        self.assertEqual(coordinator['environment']['HYPERFRAMES_WORKER_MODE'], 'preview-cleanup')
        self.assertNotIn('HYPERFRAMES_RENDERER_URL', coordinator['environment'])
        self.assertFalse(coordinator.get('ports'))
        dev = load("docker-compose.hyperframes.yml")["services"]
        worker = services["worker"]
        env_path = worker["environment"]["UV_ENV_FILE"]
        mount = next(volume for volume in worker["volumes"] if isinstance(volume, dict) and volume["target"] == env_path)
        self.assertEqual(mount["source"], "${HYPERFRAMES_9ROUTER_ENV_FILE:-/dev/null}")
        self.assertTrue(mount["read_only"])
        self.assertFalse(mount["bind"]["create_host_path"])
        for config in (services, dev):
            self.assertFalse(config["worker"]["env_file"][0]["required"])
            self.assertEqual([name for name, service in config.items() if "HYPERFRAMES_9ROUTER_ENV_FILE" in str(service)], ["worker"])

    @patch.object(trigger.time, 'sleep')
    @patch.object(trigger.subprocess, 'run')
    def test_image_pull_retries_a_connection_reset(self, run, sleep):
        run.side_effect = [subprocess.CompletedProcess([], 1, stderr='connection reset by peer'),
                           subprocess.CompletedProcess([], 0)]
        trigger.pull_image(['docker'], 'release-image')
        self.assertEqual(run.call_count, 2)
        sleep.assert_called_once()

    @patch.object(trigger.subprocess, 'run')
    def test_final_image_pull_error_omits_signed_blob_url(self, run):
        run.return_value = subprocess.CompletedProcess([], 1, stderr='Get "https://registry.test/blob?sig=fixture": denied')
        with self.assertRaises(SystemExit) as failure:
            trigger.pull_image(['docker'], 'release-image')
        self.assertIn('denied', str(failure.exception))
        self.assertNotIn('sig=fixture', str(failure.exception))
        run.assert_called_once()

    def test_coolify_uses_its_existing_bridge(self):
        path = ROOT / 'deploy/docker-compose.coolify.yml'
        overlay = yaml.load(path.read_text(), Loader=yaml.BaseLoader)
        self.assertEqual(overlay['networks']['default']['external'], 'true')
        self.assertIn('COMPOSE_PROJECT_NAME', overlay['networks']['default']['name'])
        self.assertEqual(path.read_text().count('!override'), 1)
        self.assertIn('-f docker-compose.production.yml -f deploy/docker-compose.coolify.yml up',
                      (ROOT / 'deploy/trigger.py').read_text())


if __name__ == '__main__':
    unittest.main()
