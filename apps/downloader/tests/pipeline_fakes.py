"""Claimed database jobs and private per-attempt fixtures, with no network."""
import hashlib
import tempfile
import uuid
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace

from app.job_execution import excluded_egress, record_egress
from app.queue import claim_job, enqueue
from app.session_resources import SessionLimits

from tests.conftest import new_conn


def claimed_job(conn, kind, payload, *, project_id, user_id):
    job_id = enqueue(conn, kind, payload, project_id=project_id, user_id=user_id, priority=1000)
    job = claim_job(conn, 'fixture-'+uuid.uuid4().hex, (kind,))
    assert job and job.id == job_id
    return job


class MemoryStorage:
    def __init__(self):
        self.objects = {}

    def exists(self, key):
        return key in self.objects

    def put_bytes(self, key, data, content_type):
        self.objects[key] = data

    def put_file(self, key, path, content_type):
        self.put_bytes(key, path.read_bytes(), content_type)

    def get_bytes(self, key):
        return self.objects[key]

    def download_to(self, key, path):
        path.write_bytes(self.get_bytes(key))

    def delete(self, key):
        self.objects.pop(key, None)


class SessionFactory:
    def __init__(self, root):
        self.root, self.sessions = root, []

    @contextmanager
    def __call__(self, conn, job, url, **options):
        with tempfile.TemporaryDirectory(dir=self.root, prefix='pipeline-session-') as path:
            directory = Path(path)
            profile, staging = directory/'profile', directory/'staging'
            profile.mkdir()
            staging.mkdir()
            fingerprint = hashlib.sha256(path.encode()).hexdigest()
            with new_conn() as state:
                state.execute("set local lock_timeout='2s'")
                exclusions = excluded_egress(state, job)
                assert fingerprint not in exclusions
                record_egress(state, job, fingerprint)
            session = SimpleNamespace(staging_dir=staging, profile=profile,
                egress_fingerprint=fingerprint, exclusions=exclusions,
                source_closed=False, attempt=job.attempts, closed=False)
            session.check_active = lambda: None
            session.close_source = lambda: setattr(session, 'source_closed', True)
            self.sessions.append(session)
            try:
                yield session
            finally:
                session.close_source()
                session.closed = True


def batch_options(root):
    def verify(path, *, kind, expected_duration=None, session=None):
        assert path.is_file() and path.stat().st_size > 0
        assert session is None or session.source_closed

    return {'session_factory': SessionFactory(root),
        'resolve_media': lambda *args, **kwargs: object(), 'verify': verify,
        'limits': SessionLimits(root=root/'sessions', disk_path=Path('/work'), min_memory_bytes=0)}
