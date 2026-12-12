import os
from pathlib import Path

import psycopg
import pytest

TEST_DB_URL = os.environ.get(
    "TEST_DATABASE_URL",
    "postgresql://postgres:postgres@localhost:55432/klipmatic",
)
DB_PKG = Path(__file__).resolve().parents[3] / "packages" / "db"


@pytest.fixture
def conn():
    """Database bersih untuk setiap tes."""
    with psycopg.connect(TEST_DB_URL, autocommit=True) as c:
        c.execute("drop schema if exists public cascade; create schema public;")
        c.execute("drop schema if exists auth cascade;")
        c.execute((DB_PKG / "sql" / "000_auth_shim.sql").read_text())
        for migration in sorted((DB_PKG / 'migrations').glob('*.sql')):
            c.execute(migration.read_text())
    with psycopg.connect(TEST_DB_URL) as c:
        yield c


def new_conn():
    return psycopg.connect(TEST_DB_URL)
