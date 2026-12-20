"""Verify sanitized Realtime evidence for the qualified staging Compose project."""

import json
from pathlib import Path
import sys
from uuid import UUID


def verify_realtime(evidence, revision, deployment_id):
    if (not isinstance(evidence, dict) or evidence.get("status") != "passed"
            or evidence.get("stage") != "editor_ready" or evidence.get("revision") != revision
            or evidence.get("deployment_id") != deployment_id):
        raise ValueError("Successful Realtime evidence for this staging project and revision is required.")
    for key in ("project_id", "job_id"):
        try:
            UUID(evidence[key])
        except (KeyError, TypeError, ValueError, AttributeError) as error:
            raise ValueError(f"Realtime evidence is missing a valid {key}.") from error


if __name__ == "__main__":
    _, report, revision, deployment = sys.argv
    try:
        verify_realtime(json.loads(Path(report).read_text()), revision, deployment)
    except (OSError, ValueError) as error:
        raise SystemExit(f"Realtime staging verification failed. {error}") from None
