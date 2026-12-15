"""Check the private release queue and verify a playable export."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import signal
import subprocess
import sys
import tempfile
from collections.abc import Callable
from dataclasses import asdict, dataclass
from pathlib import Path
from time import monotonic, sleep
from typing import Literal
from uuid import UUID, uuid5

import psycopg
from botocore.exceptions import ClientError
from psycopg.types.json import Jsonb

from app.storage import Storage, storage_from_env

TIMEOUT_SECONDS = 300
ACTION = "release-smoke"
PROBE = "probe_asset"
EXPORT = "hyperframes_export"
SCENE = Path(__file__).parent / "fixtures" / "release-smoke-scene.json"
BROWSER_FIXTURE = SCENE.with_name("browser-smoke.mp4")
BROWSER_FIXTURE_SHA = "cf5f21c10c9bf531a4c578fb14e1a95f25df0c185cd0e01e574cba25df58129c"


class SmokeFailure(Exception):
    pass


class SmokeTimeout(SmokeFailure):
    pass


@dataclass(frozen=True)
class SmokeReport:
    revision: str
    deployment_id: str
    status: Literal["passed", "failed"]
    stage: str
    job_ids: dict[str, str]
    reason: str | None = None
    fixture_sha256: str | None = None


@dataclass(frozen=True)
class Fixtures:
    owner: UUID
    receipt: UUID
    project: UUID
    asset: UUID
    revision: UUID
    export: UUID
    job: dict[str, UUID]

    @classmethod
    def for_deployment(cls, owner: UUID, deployment: str) -> Fixtures:
        receipt = uuid5(owner, f"{ACTION}:{deployment}")
        return cls(owner, receipt, uuid5(receipt, "project"), uuid5(receipt, "asset"),
                   uuid5(receipt, "revision"), uuid5(receipt, "export"),
                   {kind: uuid5(receipt, kind) for kind in (PROBE, EXPORT)})

    @property
    def upload_key(self) -> str:
        return f"{ACTION}/{self.owner}/{self.project}/{self.asset}.mp4"

    @property
    def export_prefix(self) -> str:
        return f"hyperframes/{self.owner}/{self.project}/exports/{self.export}/"


@dataclass
class Progress:
    revision: str
    deployment: str
    job_ids: dict[str, str]
    deadline: float
    stage: str = "receipt"

    def enter(self, stage: str) -> None:
        self.stage = stage
        print(json.dumps({"event": "release_smoke.stage", "revision": self.revision,
                          "deployment_id": self.deployment, "stage": stage, "job_ids": self.job_ids}),
              file=sys.stderr, flush=True)
        self.remaining()

    def remaining(self) -> float:
        seconds = self.deadline - monotonic()
        if seconds <= 0:
            raise SmokeTimeout("budget_expired")
        return seconds

    def wait(self, ready: Callable[[], bool]) -> None:
        while True:
            self.remaining()
            if ready():
                self.remaining()
                return
            sleep(min(0.5, self.remaining()))

    def report(self, reason: str | None = None) -> SmokeReport:
        return SmokeReport(self.revision, self.deployment, "failed" if reason else "passed",
                           self.stage, self.job_ids, reason)

    def ffmpeg(self, *args: str) -> None:
        subprocess.run(["ffmpeg", "-nostdin", "-loglevel", "error", *args], check=True,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=self.remaining())
        self.remaining()


def _reserve(conn, fixture: Fixtures, progress: Progress) -> dict:
    scene = json.loads(SCENE.read_text(encoding="utf-8"))["snapshot"]
    payload_hash = hashlib.sha256(progress.revision.encode()).hexdigest()
    with conn.transaction():
        row = conn.execute("""select action,payload_hash,result from hyperframe_requests
            where user_id=%s and request_key=%s""", (fixture.owner, fixture.receipt)).fetchone()
        if row:
            if row[:2] != (ACTION, payload_hash):
                raise SmokeFailure("deployment_revision_mismatch")
            return row[2]
        receipt = {"project_id": str(fixture.project), "job_ids": progress.job_ids, "report": None}
        conn.execute("""insert into hyperframe_requests (user_id,request_key,action,payload_hash,result)
            values (%s,%s,%s,%s,%s)""", (fixture.owner, fixture.receipt, ACTION, payload_hash, Jsonb(receipt)))
        conn.execute("""insert into projects (id,user_id,title,kind,settings)
            values (%s,%s,'Release smoke','hyperframes',%s)""",
            (fixture.project, fixture.owner, Jsonb({"release_smoke": str(fixture.receipt)})))
        conn.execute("insert into hyperframe_projects (project_id) values (%s)", (fixture.project,))
        conn.execute("insert into hyperframe_revisions (id,project_id,number,input) values (%s,%s,1,%s)",
                     (fixture.revision, fixture.project, Jsonb({"output": scene["output"], "assetIds": []})))
        return receipt


def _job(conn, fixture: Fixtures, kind: str):
    with conn.transaction():
        return conn.execute("""select status from jobs where id=%s and type=%s and user_id=%s and project_id=%s""",
                            (fixture.job[kind], kind, fixture.owner, fixture.project)).fetchone()


def _enqueue(conn, fixture: Fixtures, kind: str, payload: dict, max_attempts: int) -> None:
    conn.execute("""insert into jobs (id,type,payload,user_id,project_id,max_attempts) values (%s,%s,%s,%s,%s,%s)""",
                 (fixture.job[kind], kind, Jsonb(payload), fixture.owner, fixture.project, max_attempts))


def _enqueue_probe(conn, storage: Storage, fixture: Fixtures, progress: Progress, path: Path, *, pre_encoded=False) -> None:
    if _job(conn, fixture, PROBE):
        return
    if not pre_encoded:
        progress.ffmpeg("-f", "lavfi", "-i", "testsrc2=size=128x96:rate=12:duration=1", "-c:v", "libx264",
                        "-threads", "1", "-pix_fmt", "yuv420p", str(path))
    storage.put_file(fixture.upload_key, path, "video/mp4")
    progress.remaining()
    with conn.transaction():
        conn.execute("""insert into media_assets (id,project_id,user_id,source,media_type,status,name,storage_key,
            mime_type,bytes,expires_at) values (%s,%s,%s,'upload','video','uploading','Smoke input',%s,'video/mp4',%s,
            now()+interval '3 days')""",
            (fixture.asset, fixture.project, fixture.owner, fixture.upload_key, path.stat().st_size))
        _enqueue(conn, fixture, PROBE, {"asset_id": str(fixture.asset)}, 3)


def _enqueue_export(conn, fixture: Fixtures) -> None:
    if _job(conn, fixture, EXPORT):
        return
    scene = json.loads(SCENE.read_text(encoding="utf-8"))
    with conn.transaction():
        conn.execute("""insert into hyperframe_exports
            (id,project_id,user_id,revision_id,kind,label,snapshot,content_hash,status)
            values (%s,%s,%s,%s,'layers','Release smoke',%s,%s,'queued')""",
            (fixture.export, fixture.project, fixture.owner, fixture.revision,
             Jsonb(scene["snapshot"]), scene["sha256"]))
        _enqueue(conn, fixture, EXPORT, {"export_id": str(fixture.export), "attempt": 1}, 1)


def _wait_for_pool(conn, kind: str, progress: Progress) -> None:
    progress.enter(f"{kind}.pool")

    def ready():
        with conn.transaction():
            return conn.execute("""select exists (select 1 from worker_capacity where ready
                and %s=any(supported_types) and not (%s=any(blocked_types))
                and reported_at > clock_timestamp()-interval '30 seconds')""", (kind, kind)).fetchone()[0]

    progress.wait(ready)


def _wait_for_job(conn, fixture: Fixtures, kind: str, progress: Progress) -> None:
    progress.enter(f"{kind}.job")

    def done():
        row = _job(conn, fixture, kind)
        if not row:
            raise SmokeFailure("job_missing")
        if row[0] in ("failed", "dead"):
            raise SmokeFailure("job_failed")
        return row[0] == "done"

    progress.wait(done)


def _verify_probe(conn, fixture: Fixtures) -> None:
    with conn.transaction():
        row = conn.execute("""select duration_sec,width,height from media_assets where id=%s and project_id=%s
            and user_id=%s and storage_key=%s and source='upload' and status='ready' and media_type='video'""",
            (fixture.asset, fixture.project, fixture.owner, fixture.upload_key)).fetchone()
    if not row or row[0] is None or not .9 <= float(row[0]) <= 1.1 or row[1:] != (128, 96):
        raise SmokeFailure("probe_result_invalid")


def _verify_export(conn, storage: Storage, fixture: Fixtures, progress: Progress, path: Path) -> None:
    with conn.transaction():
        row = conn.execute("""select video_key,bytes,sha256 from hyperframe_exports where id=%s and project_id=%s
            and user_id=%s and revision_id=%s and status='ready'""",
            (fixture.export, fixture.project, fixture.owner, fixture.revision)).fetchone()
    if not row:
        raise SmokeFailure("export_result_missing")
    if row[0] != f"{fixture.export_prefix}{row[2]}.mp4":
        raise SmokeFailure("export_object_outside_run")
    try:
        storage.download_to(row[0], path)
    except FileNotFoundError:
        raise SmokeFailure("export_object_missing") from None
    except ClientError as error:
        if error.response.get("Error", {}).get("Code") in ("404", "NoSuchKey", "NotFound"):
            raise SmokeFailure("export_object_missing") from None
        raise
    progress.remaining()
    with path.open("rb") as file:
        header = file.read(8)
        file.seek(0)
        digest = hashlib.file_digest(file, "sha256").hexdigest()
    if len(header) < 8 or header[4:8] != b"ftyp" or path.stat().st_size != row[1] or digest != row[2]:
        raise SmokeFailure("export_checksum_invalid")
    try:
        progress.ffmpeg("-xerror", "-err_detect", "explode", "-abort_on", "empty_output", "-i", str(path),
                        "-map", "0:v:0", "-f", "null", "-")
    except subprocess.CalledProcessError:
        raise SmokeFailure("export_decode_failed") from None


def _exercise(conn, storage: Storage, fixture: Fixtures, progress: Progress) -> None:
    with tempfile.TemporaryDirectory(prefix="klipmatic-release-smoke-") as directory:
        root = Path(directory)
        _wait_for_pool(conn, PROBE, progress)
        progress.enter(f"{PROBE}.fixture")
        _enqueue_probe(conn, storage, fixture, progress, root / "input.mp4")
        _wait_for_job(conn, fixture, PROBE, progress)
        progress.enter(f"{PROBE}.verify")
        _verify_probe(conn, fixture)
        _wait_for_pool(conn, EXPORT, progress)
        progress.enter(f"{EXPORT}.fixture")
        _enqueue_export(conn, fixture)
        _wait_for_job(conn, fixture, EXPORT, progress)
        progress.enter(f"{EXPORT}.verify")
        _verify_export(conn, storage, fixture, progress, root / "export.mp4")


def _exercise_browser_storage(conn, storage: Storage, fixture: Fixtures, progress: Progress) -> None:
    _wait_for_pool(conn, PROBE, progress)
    progress.enter(f"{PROBE}.fixture")
    _enqueue_probe(conn, storage, fixture, progress, BROWSER_FIXTURE, pre_encoded=True)
    _wait_for_job(conn, fixture, PROBE, progress)
    progress.enter("browser_storage.verify")
    _verify_probe(conn, fixture)
    with tempfile.TemporaryDirectory(prefix="klipmatic-browser-storage-") as directory:
        path = Path(directory) / "input.mp4"
        storage.download_to(fixture.upload_key, path)
        with path.open("rb") as media:
            if hashlib.file_digest(media, "sha256").hexdigest() != BROWSER_FIXTURE_SHA:
                raise SmokeFailure("browser_fixture_checksum_invalid")


def _save_result(conn, fixture: Fixtures, report: SmokeReport) -> bool:
    with conn.transaction():
        active = conn.execute("""select exists (select 1 from jobs where project_id=%s and
            (status in ('queued','running') or worker_cleanup_until > clock_timestamp()))""",
            (fixture.project,)).fetchone()[0]
        if active:
            return False
        conn.execute("""update hyperframe_requests set result=jsonb_set(result,'{report}',%s)
            where user_id=%s and request_key=%s and action=%s""",
            (Jsonb(asdict(report)), fixture.owner, fixture.receipt, ACTION))
        return True


def _cleanup(conn, storage: Storage, fixture: Fixtures, progress: Progress) -> None:
    own_export = re.compile(re.escape(fixture.export_prefix) + r"[0-9a-f]{64}\.mp4")
    with conn.transaction():
        project = conn.execute("""select user_id,settings->>'release_smoke' from projects where id=%s""",
                               (fixture.project,)).fetchone()
        if project is None:
            return
        if project != (fixture.owner, str(fixture.receipt)):
            raise SmokeFailure("fixture_ownership_changed")
        uploads = conn.execute("""select storage_key from media_assets where project_id=%s and source='upload'""",
                               (fixture.project,)).fetchall()
        tracked = conn.execute("select object_key from hyperframe_artifact_gc where project_id=%s",
                               (fixture.project,)).fetchall()
        if any(key != fixture.upload_key for key, in uploads) or any(
                key != fixture.upload_key and not own_export.fullmatch(key) for key, in tracked):
            raise SmokeFailure("fixture_ownership_changed")
        result = conn.execute("select video_key from hyperframe_exports where id=%s and project_id=%s and user_id=%s",
                              (fixture.export, fixture.project, fixture.owner)).fetchone()
    keys = {fixture.upload_key, *(key for key, in tracked)}
    if result and result[0] and own_export.fullmatch(result[0]):
        keys.add(result[0])
    for key in sorted(keys):
        progress.remaining()
        storage.delete(key)
    progress.remaining()
    with conn.transaction():
        conn.execute("delete from projects where id=%s and user_id=%s", (fixture.project, fixture.owner))
        conn.execute("delete from hyperframe_artifact_gc where project_id=%s and object_key=any(%s)",
                     (fixture.project, list(keys)))


def _reason(error: Exception) -> str:
    if isinstance(error, (SmokeTimeout, subprocess.TimeoutExpired)):
        return "budget_expired"
    return str(error) if isinstance(error, SmokeFailure) else type(error).__name__


def run_release_smoke(conn, storage: Storage, owner_id: UUID, revision: str, deployment_id: str, *,
                      timeout_sec: float = TIMEOUT_SECONDS, browser_storage: bool = False) -> SmokeReport:
    fixture = Fixtures.for_deployment(owner_id, deployment_id + ":browser-storage" if browser_storage else deployment_id)
    progress = Progress(revision, deployment_id, {kind: str(job) for kind, job in fixture.job.items()
                                                if not browser_storage or kind == PROBE},
                        monotonic() + timeout_sec)
    acquired = False

    def lock():
        nonlocal acquired
        with conn.transaction():
            acquired = conn.execute("select pg_try_advisory_lock(hashtextextended(%s, 0))",
                                    (str(fixture.receipt),)).fetchone()[0]
        return acquired

    try:
        progress.enter("receipt")
        progress.wait(lock)
        receipt = _reserve(conn, fixture, progress)
        if receipt["report"]:
            report = SmokeReport(**receipt["report"])
        else:
            try:
                if browser_storage:
                    _exercise_browser_storage(conn, storage, fixture, progress)
                    report = SmokeReport(revision, deployment_id, "passed", progress.stage, progress.job_ids,
                                         fixture_sha256=BROWSER_FIXTURE_SHA)
                else:
                    _exercise(conn, storage, fixture, progress)
                    report = progress.report()
            except (SmokeTimeout, subprocess.TimeoutExpired):
                raise
            except Exception as error:
                report = progress.report(_reason(error))
            progress.remaining()
            if not _save_result(conn, fixture, report):
                return report if report.status == "failed" else progress.report("fixtures_still_active")
        progress.enter("cleanup")
        _cleanup(conn, storage, fixture, progress)
        progress.remaining()
        return report
    except Exception as error:
        return progress.report(_reason(error))
    finally:
        if acquired:
            try:
                with conn.transaction():
                    conn.execute("select pg_advisory_unlock(hashtextextended(%s, 0))", (str(fixture.receipt),))
            except psycopg.Error:
                conn.close()


def _alarm(*_):
    raise SmokeTimeout("budget_expired")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--revision", required=True)
    parser.add_argument("--deployment-id", required=True)
    parser.add_argument("--mode", choices=("legacy", "browser-storage"), default="legacy")
    args = parser.parse_args()
    if not re.fullmatch(r"[0-9a-f]{40}", args.revision) or not re.fullmatch(r"[A-Za-z0-9._-]{1,128}", args.deployment_id):
        parser.error("A commit SHA and a valid deployment ID are required.")
    started = monotonic()
    if hasattr(signal, "setitimer"):
        signal.signal(signal.SIGALRM, _alarm)
        signal.setitimer(signal.ITIMER_REAL, TIMEOUT_SECONDS)
    try:
        owner = UUID(os.environ["RELEASE_SMOKE_OWNER_ID"])
        with psycopg.connect(os.environ["DATABASE_URL"], autocommit=True, connect_timeout=5,
                             options="-c statement_timeout=10000 -c lock_timeout=3000") as conn:
            storage = storage_from_env()
            report = run_release_smoke(conn, storage, owner, args.revision, args.deployment_id,
                                       timeout_sec=TIMEOUT_SECONDS - (monotonic() - started),
                                       browser_storage=args.mode == "browser-storage")
    except Exception as error:
        report = SmokeReport(args.revision, args.deployment_id, "failed", "startup", {}, _reason(error))
    finally:
        if hasattr(signal, "setitimer"):
            signal.setitimer(signal.ITIMER_REAL, 0)
    print(json.dumps(asdict(report)), flush=True)
    return 0 if report.status == "passed" else 1


if __name__ == "__main__":
    sys.exit(main())
