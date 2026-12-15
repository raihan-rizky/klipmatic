import hashlib
import time
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import pytest

from app.handlers.probe_asset import handle_probe_asset
from app.queue import claim_job, complete_job, enqueue
from app.worker import run_claimed
from scripts import release_smoke as smoke
from tests.conftest import new_conn

REVISION = "a" * 40
FOREIGN_KEY = "hyperframes/another-owner/another-project/exports/other/video.mp4"


class MemoryStorage:
    def __init__(self):
        self.objects = {FOREIGN_KEY: b"unrelated"}

    def put_file(self, key, path, content_type):
        self.objects[key] = path.read_bytes()

    def download_to(self, key, dest):
        if key not in self.objects:
            raise FileNotFoundError(key)
        dest.write_bytes(self.objects[key])

    def delete(self, key):
        self.objects.pop(key, None)


def make_owner(conn):
    owner_id = uuid4()
    conn.execute("insert into profiles (user_id) values (%s)", (owner_id,))
    conn.commit()
    return owner_id


@pytest.fixture
def owner(conn):
    return make_owner(conn)


def _ready(conn, kind, worker):
    conn.execute("select report_worker_capacity(%s,%s,null,true)", (worker, [kind]))
    conn.commit()


def _settle_probe(conn, storage):
    job = claim_job(conn, "probe-worker", ("probe_asset",))
    if job:
        run_claimed(conn, job, {"probe_asset": lambda db, item: handle_probe_asset(db, item, storage=storage)})
    return job


def _work(storage, *, exports=1, output="good"):
    with new_conn() as conn:
        _ready(conn, "probe_asset", "probe-worker")
        _ready(conn, "hyperframes_export", "render-worker")
        rendered = []
        deadline = time.monotonic() + 15
        while len(rendered) < exports and time.monotonic() < deadline:
            _settle_probe(conn, storage)
            job = claim_job(conn, "render-worker", ("hyperframes_export",))
            if not job:
                time.sleep(.02)
                continue
            upload = next(key for key in storage.objects if key.startswith("release-smoke/") and job.project_id in key)
            data = storage.objects[upload] if output != "corrupt" else b"1234ftyp undecodable"
            digest = hashlib.sha256(data).hexdigest()
            export_id = job.payload["export_id"]
            key = f"hyperframes/{job.user_id}/{job.project_id}/exports/{export_id}/{digest}.mp4"
            if output == "foreign":
                key = FOREIGN_KEY
            elif output != "missing":
                storage.objects[key] = data
            conn.execute("""update hyperframe_exports set status='ready', video_key=%s, bytes=%s,
                sha256=%s, probe='{}', completed_at=now() where id=%s""", (key, len(data), digest, export_id))
            assert complete_job(conn, job.id, worker_id=job.worker_id, attempt=job.attempts)
            rendered.append(job.id)
        assert len(rendered) == exports
        return rendered


def test_same_deployment_rejoins_and_new_deployment_creates_jobs(legacy_conn):
    conn = legacy_conn
    owner = make_owner(conn)
    storage = MemoryStorage()

    def run(deployment):
        with new_conn() as client:
            return smoke.run_release_smoke(client, storage, owner, REVISION, deployment, timeout_sec=12)

    with ThreadPoolExecutor(max_workers=3) as pool:
        worker = pool.submit(_work, storage, exports=2)
        left = pool.submit(run, "deployment-one")
        right = pool.submit(run, "deployment-one")
        first = left.result()
        joined = right.result()
        second = run("deployment-two")
        assert worker.result() == [first.job_ids["hyperframes_export"], second.job_ids["hyperframes_export"]]
    assert first.status == second.status == "passed"
    assert first == joined
    assert all(first.job_ids[kind] != second.job_ids[kind] for kind in first.job_ids)
    assert conn.execute("select count(*) from hyperframe_requests where action='release-smoke'").fetchone() == (2,)
    assert conn.execute("select count(*) from projects where user_id=%s", (owner,)).fetchone() == (0,)
    assert storage.objects == {FOREIGN_KEY: b"unrelated"}


@pytest.mark.parametrize("output, reason", [
    ("missing", "export_object_missing"),
    ("corrupt", "export_decode_failed"),
    ("foreign", "export_object_outside_run"),
])
def test_ready_export_requires_its_own_decodable_object(legacy_conn, output, reason):
    conn = legacy_conn
    owner = make_owner(conn)
    storage = MemoryStorage()
    with ThreadPoolExecutor() as pool:
        worker = pool.submit(_work, storage, output=output)
        report = smoke.run_release_smoke(conn, storage, owner, REVISION, "bad-export", timeout_sec=12)
        assert worker.result() == [report.job_ids["hyperframes_export"]]
    assert report.status == "failed"
    assert report.stage == "hyperframes_export.verify"
    assert report.reason == reason
    assert storage.objects == {FOREIGN_KEY: b"unrelated"}
    assert conn.execute("select count(*) from projects where user_id=%s", (owner,)).fetchone() == (0,)


def test_smoke_uses_one_five_minute_budget(legacy_conn, monkeypatch):
    conn = legacy_conn
    owner = make_owner(conn)
    storage = MemoryStorage()
    _ready(conn, "probe_asset", "probe-worker")
    busy_id = enqueue(conn, "analyze", {})
    busy = claim_job(conn, "probe-worker", ("analyze",))
    assert busy.id == busy_id
    assert conn.execute("select state from worker_availability('probe_asset')").fetchone() == ("busy",)
    conn.commit()
    clock = 0.0
    released = False

    def advance(seconds):
        nonlocal clock, released
        clock += seconds
        if clock >= 240 and not released:
            with new_conn() as worker_db:
                assert complete_job(worker_db, busy.id, worker_id=busy.worker_id, attempt=busy.attempts)
                assert _settle_probe(worker_db, storage)
            released = True

    monkeypatch.setattr(smoke, "monotonic", lambda: clock)
    monkeypatch.setattr(smoke, "sleep", advance)
    report = smoke.run_release_smoke(conn, storage, owner, REVISION, "renderer-offline")
    assert released
    assert clock == 300
    assert report.status == "failed"
    assert report.stage == "hyperframes_export.pool"
    assert set(report.job_ids) == {"probe_asset", "hyperframes_export"}
    assert conn.execute("select status from jobs where id=%s", (report.job_ids["probe_asset"],)).fetchone() == ("done",)
    assert any(key.startswith("release-smoke/") for key in storage.objects)


@pytest.mark.parametrize("checksum_matches", [True, False])
def test_browser_storage_smoke_probes_its_pre_encoded_file_without_rendering(conn, owner, monkeypatch, checksum_matches):
    storage = MemoryStorage()
    if not checksum_matches:
        monkeypatch.setattr(smoke, "BROWSER_FIXTURE_SHA", "0" * 64)

    def work():
        with new_conn() as worker:
            _ready(worker, "probe_asset", "probe-worker")
            deadline = time.monotonic() + 12
            while time.monotonic() < deadline:
                if job := _settle_probe(worker, storage):
                    return str(job.id)
                time.sleep(.02)
        pytest.fail("The browser storage probe did not enqueue its fixture")

    with ThreadPoolExecutor() as pool:
        probe = pool.submit(work)
        report = smoke.run_release_smoke(conn, storage, owner, REVISION, "browser-storage", timeout_sec=12, browser_storage=True)
        assert report.job_ids == {"probe_asset": probe.result()}

    assert report.stage == "browser_storage.verify"
    assert report.status == ("passed" if checksum_matches else "failed")
    assert report.reason == (None if checksum_matches else "browser_fixture_checksum_invalid")
    assert storage.objects == {FOREIGN_KEY: b"unrelated"}
