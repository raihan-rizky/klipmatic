"""Run every deployment test and fail if discovery drops or skips the suite."""

import os
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))


def main():
    suite = unittest.defaultTestLoader.discover(str(ROOT / ".github" / "tests"))
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    reports = [
        "### Deployment workflow tests",
        "",
        f"{result.testsRun - len(result.skipped)} run, {len(result.failures) + len(result.errors)} failed,"
        f" {len(result.skipped)} skipped.",
        *(f"- {case.id()} · {reason}" for case, reason in result.skipped),
    ]
    if filename := os.environ.get("GITHUB_STEP_SUMMARY"):
        with Path(filename).open("a", encoding="utf-8") as output:
            output.write("\n".join(reports) + "\n")
    if not result.testsRun or result.skipped or not result.wasSuccessful():
        raise SystemExit("The required deployment test suite did not pass.")


if __name__ == "__main__":
    main()
