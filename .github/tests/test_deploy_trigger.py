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
            for service in trigger.SERVICES
        },
        "smoke": {"revision": commit, "status": "passed", "stage": "hyperframes_export.verify",
                  "deployment_id": "klipmatic-stage-test",
                  "job_ids": {"probe_asset": "d8554587-513f-4149-a0ab-dd5f01bacd2f",
                              "hyperframes_export": "70c17743-c100-4bab-a480-dfa2c2e55c47"}},
    }


class TriggerTests(unittest.TestCase):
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

    def test_live_smoke_uses_fixed_command_and_reports_failures_with_last_stage(self):
        commit = "a" * 40
        deployment = "live-deployment"
        report = {**staging_receipt(commit)["smoke"], "status": "failed", "deployment_id": deployment}
        stage = json.dumps({**report, "event": "release_smoke.stage"})
        failed = subprocess.CompletedProcess([], 1, stdout=json.dumps(report), stderr=stage)
        hung = subprocess.TimeoutExpired([], 310, stderr=stage.encode())
        with patch.object(trigger, "container_ids", return_value=["1" * 64]), \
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
        events.web.side_effect = [("3" * 64, prior), live, live]
        events.claimers.side_effect = [["1" * 64, "2" * 64], []]
        events.wait.return_value = {"commit": commit, "status": switch_status}
        events.api.return_value = {"deployments": [{"deployment_uuid": "deployment"}]}
        if switch_status == "rejected":
            events.api.side_effect = HTTPError("http://localhost/deploy", 422, "unconfirmed input", None, None)
        events.smoke.return_value = smoke_failure
        config = {"token": "api-token", "application_uuid": "application"}
        with patch.multiple(trigger, load_config=Mock(return_value=config), check_main=events.check,
                            pull_images=events.pull, web_identity=events.web, claimer_ids=events.claimers,
                            drain_claimers=events.drain, configure_release=events.configure,
                            api=events.api, wait_deployment=events.wait, wait_for_web=events.health,
                            run_release_smoke=events.smoke), patch.object(trigger.subprocess, "run") as start:
            expected = (
                f"active revision {commit}.*hyperframes_export.verify" if smoke_failure else "Coolify deployment failed"
            )
            if switch_status == "rejected":
                expected = "Coolify rejected the deployment request"
            with self.assertRaisesRegex(SystemExit, expected):
                trigger.deploy(self.request())
        names = [call[0] for call in events.mock_calls]
        self.assertLess(names.index("pull"), names.index("drain"))
        self.assertLess(names.index("drain"), names.index("configure"))
        self.assertEqual(events.configure.call_args_list[0].args, ("api-token", "application", commit))
        if smoke_failure:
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
        for name in ("hyperframes-worker", "hyperframes-renderer"):
            self.assertIn(name, services)
            self.assertIn(name, builds)
            self.assertIn(name, matrix)
            self.assertIn(name, trigger.SERVICES)
        renderer = services["hyperframes-renderer"]
        self.assertEqual(renderer["networks"], ["hyperframes-render"])
        self.assertTrue(runtime["networks"]["hyperframes-render"]["internal"])
        self.assertFalse(renderer.get("ports"))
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

    def test_coolify_uses_its_existing_bridge_and_isolates_the_renderer(self):
        path = ROOT / 'deploy/docker-compose.coolify.yml'
        overlay = yaml.load(path.read_text(), Loader=yaml.BaseLoader)
        self.assertEqual(overlay['services']['hyperframes-worker']['networks'], ['default', 'hyperframes-render'])
        self.assertEqual(overlay['services']['hyperframes-renderer']['networks'], ['hyperframes-render'])
        self.assertEqual(overlay['networks']['default']['external'], 'true')
        self.assertIn('COMPOSE_PROJECT_NAME', overlay['networks']['default']['name'])
        self.assertEqual(path.read_text().count('!override'), 5)
        self.assertIn('-f docker-compose.production.yml -f deploy/docker-compose.coolify.yml up',
                      (ROOT / 'deploy/trigger.py').read_text())


if __name__ == '__main__':
    unittest.main()
