import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]


def load_check(name):
    path = ROOT / ".github" / "ci" / f"{name}.py"
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class CheckSelectionTests(unittest.TestCase):
    def test_only_known_documentation_can_skip_realtime(self):
        checks = load_check("checks")
        self.assertFalse(checks.select_realtime(["README.md", "docs/ci/runbook.md"]))
        for paths in ([], None, ["docs/example.yml"], ["apps/web/components/Editor.tsx"],
                      ["packages/db/migrations/0023.sql", "docs/migration.md"],
                      [".github/workflows/ci.yml"], ["bun.lock"], ["unrecognized-path"]):
            with self.subTest(paths=paths):
                self.assertTrue(checks.select_realtime(paths))

    def test_failed_diff_requires_realtime(self):
        checks = load_check("checks")
        with patch.object(checks.subprocess, "check_output", side_effect=OSError):
            self.assertIsNone(checks.changed_paths("a" * 40, "b" * 40))

    def test_required_and_optional_job_results(self):
        checks = load_check("checks")
        results = {job: {"result": "success"} for job in checks.REQUIRED_JOBS}
        results["realtime-scope"]["outputs"] = {"required": "false", "reason": "independent documentation"}
        results["realtime"] = {"result": "skipped"}
        self.assertEqual(checks.failures(results), [])
        results["realtime-scope"]["outputs"]["required"] = "true"
        self.assertEqual(checks.failures(results), ["realtime: skipped"])
        results["realtime"]["result"] = "success"
        for outcome in ("failure", "cancelled", "skipped"):
            with self.subTest(outcome=outcome):
                results["integration"]["result"] = outcome
                self.assertEqual(checks.failures(results), [f"integration: {outcome}"])

    def test_unexpected_scope_result_and_missing_job_are_failures(self):
        checks = load_check("checks")
        results = {job: {"result": "success"} for job in checks.REQUIRED_JOBS}
        del results["database-migration"]
        results["realtime"] = {"result": "skipped"}
        self.assertEqual(checks.failures(results),
                         ["database-migration: missing", "realtime-scope: missing decision"])


if __name__ == "__main__":
    unittest.main()
