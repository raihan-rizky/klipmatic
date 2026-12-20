"""Select the PR Realtime check and verify the final CI result."""

import json
import os
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys

REQUIRED_JOBS = (
    "realtime-scope", "unit", "integration", "storage", "database-migration",
    "build", "worker-image",
)
ROOT_DOCS = {"README.md", "CONTRIBUTING.md", "CHANGELOG.md", "LICENSE"}
DOC_EXTENSIONS = {".md", ".mdx", ".txt"}


def select_realtime(paths):
    def independent(path):
        return path in ROOT_DOCS or (
            path.startswith("docs/") and PurePosixPath(path).suffix in DOC_EXTENSIONS
        )

    return not paths or any(not independent(path) for path in paths)


def changed_paths(base, head):
    if not all(re.fullmatch(r"[0-9a-f]{40}", sha) for sha in (base, head)):
        return None
    try:
        output = subprocess.check_output(
            ["git", "diff", "--no-renames", "--name-only", "-z", f"{base}...{head}", "--"],
            timeout=60, stderr=subprocess.DEVNULL,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    return [os.fsdecode(path) for path in output.split(b"\0") if path]


def failures(needs):
    statuses = {job: outcome.get("result", "missing") for job, outcome in needs.items()}
    failed = [f"{job}: {statuses.get(job, 'missing')}" for job in REQUIRED_JOBS
              if statuses.get(job) != "success"]
    scope = needs.get("realtime-scope", {}).get("outputs", {}).get("required")
    if statuses.get("realtime-scope") == "success" and scope not in {"true", "false"}:
        failed.append("realtime-scope: missing decision")
    elif scope in {"true", "false"}:
        want = "success" if scope == "true" else "skipped"
        if statuses.get("realtime") != want:
            failed.append(f"realtime: {statuses.get('realtime', 'missing')}")
    return failed


def main():
    command = sys.argv[1]
    if command == "gate":
        errors = failures(json.loads(os.environ["CI_NEEDS"]))
        if errors:
            raise SystemExit("Required CI results did not pass\n" + "\n".join(errors))
        print("All required CI checks passed.")
        return
    if command != "select":
        raise SystemExit(f"Unknown CI command: {command}")

    required = False
    reason = "Push CI runs unconditional checks. Release qualification runs Realtime in staging."
    if os.environ["GITHUB_EVENT_NAME"] == "pull_request":
        paths = changed_paths(os.environ.get("PR_BASE", ""), os.environ.get("PR_HEAD", ""))
        required = select_realtime(paths)
        if not paths:
            reason = "Realtime required because the complete PR diff could not be confirmed."
        elif required:
            reason = f"Realtime required because the PR touched application or unclassified paths ({len(paths)} changed paths)."
        else:
            reason = f"Realtime skipped because the PR only changed documentation ({len(paths)} changed paths)."
    with Path(os.environ["GITHUB_OUTPUT"]).open("a", encoding="utf-8") as output:
        output.write(f"required={str(required).lower()}\n")
    with Path(os.environ["GITHUB_STEP_SUMMARY"]).open("a", encoding="utf-8") as summary:
        summary.write(f"### Realtime selection\n\n{reason}\n")
    print(reason)


if __name__ == "__main__":
    main()
