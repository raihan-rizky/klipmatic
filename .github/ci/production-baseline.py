"""Resolve the production database baseline as of this CI run's start."""

from datetime import datetime
import json
import os
from pathlib import Path
import re
import sys
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

SHA_GUARD = "Verify staging and production deployment revision"
# Verified against the retained release #73 staging artifact (17376999199)
# and production job (156306293495). The artifact has a 14-day retention.
FIRST_VERIFIED_PRODUCTION = (
    "raihan-rizky/klipmatic", 8708294100, "8d17c2e672b28d66320167138306d649095b0c2d",
)


class GitHub:
    def __init__(self, api_root, repo, token):
        self.root = f"{api_root.rstrip('/')}/repos/{repo}"
        self.headers = {"Accept": "application/vnd.github+json", "User-Agent": "klipmatic-ci"}
        if token:
            self.headers["Authorization"] = f"Bearer {token}"

    def get(self, path, **params):
        url = f"{self.root}/{path}"
        if params:
            url += "?" + urlencode(params)
        for attempt in range(3):
            try:
                with urlopen(Request(url, headers=self.headers), timeout=15) as response:
                    return json.load(response)
            except (URLError, TimeoutError) as error:
                if attempt == 2 or isinstance(error, HTTPError) and error.code < 500 and error.code != 429:
                    raise
                time.sleep(2 ** attempt)

    def pages(self, path, **params):
        page = 1
        while True:
            rows = self.get(path, per_page=100, page=page, **params)
            yield from rows
            if len(rows) < 100:
                return
            page += 1


def timestamp(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def select_baseline(api, repo, cutoff):
    latest = None
    for deployment in api.pages("deployments", environment="production"):
        if deployment["ref"] not in {"main", "refs/heads/main"} or timestamp(deployment["created_at"]) >= cutoff:
            continue
        # GitHub updates this field when it records a deployment status.
        if latest and timestamp(deployment["updated_at"]) < latest[0]:
            continue
        for status in api.pages(f"deployments/{deployment['id']}/statuses"):
            recorded_at = timestamp(status["created_at"])
            if status["state"] != "success" or recorded_at >= cutoff:
                continue
            if latest is None or (recorded_at, deployment["id"]) > (latest[0], latest[1]["id"]):
                latest = recorded_at, deployment, status
    if latest is None:
        raise ValueError("No successful production deployment preceded this CI run.")

    _, deployment, status = latest
    sha = deployment["sha"]
    match = re.fullmatch(
        rf"https://github\.com/{re.escape(repo)}/actions/runs/(\d+)/job/(\d+)",
        status.get("log_url") or "",
    )
    if not match or not re.fullmatch(r"[0-9a-f]{40}", sha):
        raise ValueError(f"Production deployment {deployment['id']} has no verifiable Coolify job or SHA.")
    run_id, job_id = match.groups()
    run = api.get(f"actions/runs/{run_id}")
    job = api.get(f"actions/jobs/{job_id}")
    if (run["path"] != ".github/workflows/coolify.yml" or run["event"] != "workflow_run"
            or run["head_branch"] != "main" or run["head_sha"] != sha
            or job["run_id"] != int(run_id) or job["name"] != "deploy" or job["conclusion"] != "success"
            or job.get("head_sha", sha) != sha):
        raise ValueError(f"Production deployment {deployment['id']} does not match its successful Coolify revision.")

    guarded = [step["conclusion"] for step in job.get("steps", ()) if step["name"] == SHA_GUARD]
    if guarded and guarded != ["success"]:
        raise ValueError(f"Production deployment {deployment['id']} did not pass its revision guard.")
    if not guarded:
        artifacts = api.get(f"actions/runs/{run_id}/artifacts", per_page=100)["artifacts"]
        staged = {match.group(1) for artifact in artifacts
                  if (match := re.fullmatch(r"staging-smoke-([0-9a-f]{40})-[1-9]\d*", artifact["name"]))}
        # The durable workflow-run SHA alone does not prove what a legacy run tested.
        previously_verified = not staged and (repo, deployment["id"], sha) == FIRST_VERIFIED_PRODUCTION
        if staged != {sha} and not previously_verified:
            raise ValueError(f"Production deployment {deployment['id']} has no matching legacy staging evidence.")
    return deployment["id"], sha


def main():
    repo = os.environ["GITHUB_REPOSITORY"]
    run_id = os.environ["GITHUB_RUN_ID"]
    candidate = os.environ["GITHUB_SHA"]
    api = GitHub(os.environ.get("GITHUB_API_URL", "https://api.github.com"), repo, os.environ.get("GH_TOKEN"))
    cutoff = timestamp(api.get(f"actions/runs/{run_id}")["created_at"])
    deployment, sha = select_baseline(api, repo, cutoff)
    summary = f"Database baseline {sha} from production deployment {deployment}. Candidate {candidate}."
    print(summary)
    with Path(os.environ["GITHUB_OUTPUT"]).open("a", encoding="utf-8") as output:
        output.write(f"sha={sha}\n")
    with Path(os.environ["GITHUB_STEP_SUMMARY"]).open("a", encoding="utf-8") as output:
        output.write(f"### Database migration\n\n{summary}\n")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, URLError, TimeoutError) as error:
        print(f"Cannot select the production database baseline. {error}", file=sys.stderr)
        sys.exit(1)
