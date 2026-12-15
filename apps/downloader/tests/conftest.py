import os
from contextlib import contextmanager
from pathlib import Path

import psycopg
import pytest

pytest_plugins = ['tests.source_http_fixture']

TEST_DB_URL = os.environ.get(
    "TEST_DATABASE_URL",
    "postgresql://postgres:postgres@localhost:55432/klipmatic",
)
DB_PKG = Path(__file__).resolve().parents[3] / "packages" / "db"


@contextmanager
def fresh_connection(*, before_migration=None):
    with psycopg.connect(TEST_DB_URL, autocommit=True) as c:
        c.execute("drop schema if exists public cascade; create schema public;")
        c.execute("drop schema if exists auth cascade;")
        c.execute((DB_PKG / "sql" / "000_auth_shim.sql").read_text())
        for migration in sorted((DB_PKG / 'migrations').glob('*.sql')):
            if before_migration and migration.name.startswith(before_migration):
                break
            c.execute(migration.read_text())
    with psycopg.connect(TEST_DB_URL) as c:
        yield c


@pytest.fixture
def conn():
    with fresh_connection() as db:
        yield db


@pytest.fixture
def legacy_conn():
    with fresh_connection(before_migration="0011_") as db:
        yield db


def new_conn():
    return psycopg.connect(TEST_DB_URL)


@pytest.fixture
def provider_session(tmp_path):
    from app.browser_protocol import SessionRequest
    from app.session_resources import SessionLimits
    from app.source_session import source_session

    from tests.browser_fakes import FakeRunner
    limits = SessionLimits(root=tmp_path/'sessions', disk_path=Path('/work'), min_memory_bytes=0)
    with source_session(SessionRequest('fixture', 1, 'worker', 'https://youtu.be/dQw4w9WgXcQ', ()),
                        runner=FakeRunner(), limits=limits, heartbeat=lambda: None, observe=lambda *_: None) as session:
        yield session
