from datetime import datetime, timezone
import importlib.util
from pathlib import Path
import unittest

SPEC = importlib.util.spec_from_file_location(
    "production_baseline", Path(__file__).resolve().parents[1] / "ci/production-baseline.py"
)
baseline = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(baseline)

REPO = "owner/klipmatic"
BEFORE = datetime(2026, 12, 21, 14, 0, tzinfo=timezone.utc)
FIRST = "a" * 40
SECOND = "b" * 40


class FakeGitHub:
    def __init__(self):
        self.deployments = [
            {"id": 3, "sha": SECOND, "ref": "main", "created_at": "2026-12-21T13:20:00Z",
             "updated_at": "2026-12-21T15:00:00Z"},
            {"id": 2, "sha": SECOND, "ref": "main", "created_at": "2026-12-21T13:10:00Z",
             "updated_at": "2026-12-21T13:12:00Z"},
            {"id": 1, "sha": FIRST, "ref": "main", "created_at": "2026-12-21T13:05:00Z",
             "updated_at": "2026-12-21T13:15:00Z"},
        ]
        self.run_sha = FIRST
        self.legacy_artifact_sha = FIRST
        self.guard_passed = False
        self.job_sha = FIRST

    def pages(self, path, **_params):
        if path == "deployments":
            yield from self.deployments
            return
        deployment = int(path.split("/")[1])
        if deployment == 1:
            yield {"state": "success", "created_at": "2026-12-21T13:15:00Z",
                   "log_url": f"https://github.com/{REPO}/actions/runs/10/job/11"}
        elif deployment == 2:
            yield {"state": "failure", "created_at": "2026-12-21T13:12:00Z"}
        else:
            yield {"state": "success", "created_at": "2026-12-21T15:00:00Z",
                   "log_url": f"https://github.com/{REPO}/actions/runs/20/job/21"}

    def get(self, path, **_params):
        if path == "actions/runs/10":
            return {"path": ".github/workflows/coolify.yml", "event": "workflow_run",
                    "head_branch": "main", "head_sha": self.run_sha}
        if path == "actions/jobs/11":
            return {"run_id": 10, "name": "deploy", "conclusion": "success", "head_sha": self.job_sha,
                    "steps": [{"name": "Verify staging and production deployment revision",
                               "conclusion": "success"}] if self.guard_passed else []}
        if path == "actions/runs/10/artifacts":
            return {"artifacts": [{"name": f"staging-smoke-{self.legacy_artifact_sha}-1"}]}
        raise AssertionError(path)


class ProductionBaselineTests(unittest.TestCase):
    def test_uses_last_success_that_preceded_the_run(self):
        gh = FakeGitHub()
        self.assertEqual(baseline.select_baseline(gh, REPO, BEFORE), (1, FIRST))

    def test_rejects_mismatched_release_revision(self):
        gh = FakeGitHub()
        gh.run_sha = SECOND
        with self.assertRaisesRegex(ValueError, "does not match"):
            baseline.select_baseline(gh, REPO, BEFORE)

    def test_legacy_release_needs_its_independent_staging_revision(self):
        gh = FakeGitHub()
        gh.legacy_artifact_sha = SECOND
        with self.assertRaisesRegex(ValueError, "legacy staging evidence"):
            baseline.select_baseline(gh, REPO, BEFORE)

    def test_production_sha_guard_makes_the_deployment_record_durable(self):
        gh = FakeGitHub()
        gh.guard_passed = True
        gh.legacy_artifact_sha = SECOND
        self.assertEqual(baseline.select_baseline(gh, REPO, BEFORE), (1, FIRST))
        gh.job_sha = SECOND
        with self.assertRaisesRegex(ValueError, "does not match"):
            baseline.select_baseline(gh, REPO, BEFORE)

    def test_rejects_an_absent_success(self):
        gh = FakeGitHub()
        gh.deployments.pop()
        with self.assertRaisesRegex(ValueError, "No successful production deployment"):
            baseline.select_baseline(gh, REPO, BEFORE)


if __name__ == "__main__":
    unittest.main()
