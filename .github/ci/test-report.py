"""Check that a required test suite ran and report its JUnit totals."""

import os
from pathlib import Path
import sys
import xml.etree.ElementTree as ET

# These existing cases exercise complementary platform behavior. A service
# test that skips because its fixture is missing must still fail the job.
PLATFORM_SKIPS = {
    "linux": {"real browser runtime refuses platforms outside the validated Linux image"},
    "win32": {"MCP crash closes a detached browser process group owned by its profile"},
}


def main():
    reports = []
    failed = False
    for filename in sys.argv[1:]:
        path = Path(filename)
        try:
            cases = list(ET.parse(path).iter("testcase"))
        except (OSError, ET.ParseError):
            reports.append(f"- **{path.stem}** · Missing or invalid test report")
            failed = True
            continue
        skipped = [case for case in cases if case.find("skipped") is not None]
        failures = sum(case.find("failure") is not None or case.find("error") is not None for case in cases)
        run = len(cases) - len(skipped)
        reports.append(f"- **{path.stem}** · {run} run, {failures} failed, {len(skipped)} skipped")
        allowed = PLATFORM_SKIPS.get(sys.platform, set()) if path.stem == "browser-runtime" else set()
        for case in skipped:
            detail = case.find("skipped")
            reason = detail.get("message") or detail.text or "no reason provided"
            name = case.get("name")
            reports.append(f"  - {name} · {reason}")
            failed |= name not in allowed
        failed |= run == 0 or bool(failures)

    summary = "\n".join(reports)
    print(summary)
    if filename := os.environ.get("GITHUB_STEP_SUMMARY"):
        with Path(filename).open("a", encoding="utf-8") as output:
            output.write(f"### Test results\n\n{summary}\n")
    if not reports or failed:
        raise SystemExit("A required suite was empty, unexpectedly skipped tests, or reported failures.")


if __name__ == "__main__":
    main()
