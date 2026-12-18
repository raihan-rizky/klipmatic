import os
import select
import signal
import subprocess
import sys
from contextlib import contextmanager
from dataclasses import replace
from pathlib import Path

import pytest
from app import session_resources
from app.errors import JobError
from app.session_resources import (
    MiB,
    ProcessIdentity,
    SessionLimits,
    SessionManifest,
    check_resources,
    cleanup_owned_session,
    process_identity,
    reap_abandoned_sessions,
)


def test_cleanup_rejects_symlink_escape_and_reused_pid(tmp_path):
    root = tmp_path/'root'
    root.mkdir()
    outside = tmp_path/'outside'
    outside.mkdir()
    untouched = outside/'keep'
    untouched.write_text('unrelated')
    link = root/'session-escape'
    link.symlink_to(outside, target_is_directory=True)
    manifest = SessionManifest(link, process_identity(os.getpid()))
    with pytest.raises(JobError):
        cleanup_owned_session(root, manifest)
    assert untouched.read_text() == 'unrelated'
    child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'], start_new_session=True)
    try:
        owned = root/'session-owned'
        owned.mkdir()
        reused = replace(process_identity(child.pid), started='0')
        cleanup_owned_session(root, SessionManifest(owned, process_identity(os.getpid()), [reused]))
        assert child.poll() is None and not owned.exists()
    finally:
        child.terminate()
        child.wait(timeout=3)


@pytest.mark.parametrize('reused', [False, True])
def test_discovery_requires_the_original_seed_identity(monkeypatch, reused):
    seed = ProcessIdentity(42, '1', 42, 42)
    current = seed

    def proc_entries(path):
        nonlocal current
        assert path == Path('/proc')
        if reused:
            current = replace(seed, started='2')
        return iter([Path('/proc/42')])

    monkeypatch.setattr(Path, 'iterdir', proc_entries)
    monkeypatch.setattr(Path, 'read_text', lambda *_: '42 (child) S 1')
    monkeypatch.setattr(session_resources, 'process_identity', lambda _: current)
    monkeypatch.setattr(session_resources.os, 'getpgrp', lambda: 99, raising=False)
    assert session_resources.discover_owned(None, [seed]) == ([] if reused else [seed])


def test_startup_removes_only_dead_owned_manifests(tmp_path):
    live = tmp_path/'session-live'
    dead = tmp_path/'session-dead'
    unknown = tmp_path/'unknown'
    for path in (live, dead, unknown):
        path.mkdir()
    SessionManifest(live, process_identity(os.getpid())).save()
    SessionManifest(dead, replace(process_identity(os.getpid()), started='0')).save()
    reap_abandoned_sessions(tmp_path)
    assert live.exists() and unknown.exists() and not dead.exists()


def test_invalid_supervision_intervals_cannot_disable_deadline(tmp_path):
    with pytest.raises(ValueError):
        SessionLimits(root=tmp_path, heartbeat_sec=16)
    with pytest.raises(ValueError):
        SessionLimits(root=tmp_path, bootstrap_sec=121)


def test_read_pss_converts_kib_and_only_reads_pss(monkeypatch):
    def read(path, **_):
        assert path == Path('/proc/42/smaps_rollup')
        return 'Rss: 549 kB\nPss_Anon: 1000 kB\nPss:    128 kB\nPss_Shmem: 124 kB\n'

    monkeypatch.setattr(Path, 'read_text', read)
    assert session_resources._read_pss_bytes(42) == 131072


@pytest.mark.parametrize('contents', ['Pss_Anon: 2 kB\n', 'Pss: -4 kB\n', 'Pss: 3 bytes\n'])
def test_read_pss_rejects_missing_or_invalid_values(monkeypatch, contents):
    monkeypatch.setattr(Path, 'read_text', lambda *_args, **_kwargs: contents)
    with pytest.raises(ValueError):
        session_resources._read_pss_bytes(42)


def test_read_pss_accepts_zero_and_skips_duplicate_identities(monkeypatch):
    identity = ProcessIdentity(42, '16', 42, 42)
    reads = []

    def read(path, **_):
        reads.append(path)
        return 'Pss: 0 kB\n'

    monkeypatch.setattr(session_resources, 'process_identity', lambda _: identity)
    monkeypatch.setattr(Path, 'read_text', read)
    sample = session_resources.sample_session_memory([identity, identity])
    assert (sample.pss_bytes, sample.complete) == (0, True)
    assert reads == [Path('/proc/42/smaps_rollup')]


@pytest.mark.parametrize('exc', [PermissionError, ProcessLookupError, ValueError])
def test_live_process_with_unavailable_pss_makes_sample_partial(monkeypatch, exc):
    identity = ProcessIdentity(42, '16', 42, 42)

    def unavailable(*_args, **_kwargs):
        raise exc('PSS is unavailable')

    monkeypatch.setattr(session_resources, 'process_identity', lambda _: identity)
    monkeypatch.setattr(Path, 'read_text', unavailable)
    sample = session_resources.sample_session_memory([identity])
    assert (sample.pss_bytes, sample.complete) == (0, False)


@pytest.mark.parametrize('exited', [True, False])
def test_process_exiting_or_reused_during_pss_read_is_discarded(monkeypatch, exited):
    identity = ProcessIdentity(42, '16', 42, 42)
    identities = iter([identity, None if exited else replace(identity, started='17')])

    def read(*_args, **_kwargs):
        if exited:
            raise ProcessLookupError('Exited during sampling')
        return 'Pss: 1024 kB\n'

    monkeypatch.setattr(session_resources, 'process_identity', lambda _: next(identities))
    monkeypatch.setattr(Path, 'read_text', read)
    sample = session_resources.sample_session_memory([identity])
    assert (sample.pss_bytes, sample.complete) == (0, True)


_RESIDENT_MEMORY = '''
import mmap
import sys
import time

fd, size = map(int, sys.argv[1:])
flags = mmap.MAP_SHARED if fd >= 0 else mmap.MAP_PRIVATE
with mmap.mmap(fd, size, flags=flags) as mapping:
    for offset in range(0, size, mmap.PAGESIZE):
        mapping[offset] = 1
    print('ready', flush=True)
    time.sleep(30)
'''


@contextmanager
def resident_processes(size, count, *, shared=False):
    descriptor = os.memfd_create('shared-memory-fixture') if shared else -1
    children = []
    try:
        if shared:
            os.ftruncate(descriptor, size)
        for _ in range(count):
            children.append(subprocess.Popen(
                [sys.executable, '-c', _RESIDENT_MEMORY, str(descriptor), str(size)],
                stdout=subprocess.PIPE, text=True, start_new_session=True,
                pass_fds=(descriptor,) if shared else (),
            ))
        for child in children:
            assert select.select([child.stdout], [], [], 12)[0], 'Memory fixture did not respond'
            assert child.stdout.readline().strip() == 'ready'
        identities = [process_identity(child.pid) for child in children]
        assert all(identities)
        yield identities
    finally:
        for child in children:
            child.send_signal(signal.SIGTERM)
        for child in children:
            child.wait(timeout=3)
            child.stdout.close()
        if shared:
            os.close(descriptor)


@pytest.mark.skipif(sys.platform != 'linux', reason='Linux PSS accounting')
def test_shared_pages_do_not_trip_the_session_limit(tmp_path):
    with resident_processes(128 * MiB, 13, shared=True) as identities:
        page_size = os.sysconf('SC_PAGE_SIZE')
        summed_rss = sum(int(Path(f'/proc/{ident.pid}/statm').read_text().split()[1]) * page_size
                         for ident in identities)
        assert summed_rss > 1536 * MiB
        manifest = SessionManifest(tmp_path, process_identity(os.getpid()), identities)
        sample = check_resources(SessionLimits(root=tmp_path, disk_path=Path('/work')), manifest)

    assert sample.complete and 100 * MiB < sample.pss_bytes < 1536 * MiB


@pytest.mark.skipif(sys.platform != 'linux', reason='Linux PSS accounting')
def test_private_pages_trip_the_session_limit_with_safe_diagnostics(tmp_path, monkeypatch, caplog):
    pss_bytes = 12 * MiB
    with resident_processes(32 * MiB, 1) as identities:
        limits = SessionLimits(root=tmp_path, disk_path=Path('/work'), pss_bytes=pss_bytes)
        manifest = SessionManifest(tmp_path, process_identity(os.getpid()), identities)
        with pytest.raises(JobError) as failure:
            check_resources(limits, manifest, phase='bootstrap')
        assert (failure.value.reason, failure.value.terminal, failure.value.phase) == ('MEMORY_LIMIT', True, 'bootstrap')

        event = next(record.event_fields for record in caplog.records if record.getMessage() == 'source.memory.limit')
        assert event['session_pss_bytes'] > pss_bytes
        assert event['session_pss_limit_bytes'] == pss_bytes
        assert event['reason'] == 'MEMORY_LIMIT'
        assert str(tmp_path) not in caplog.text and 'smaps_rollup' not in caplog.text

        at_limit = session_resources.SessionMemorySample(pss_bytes, True)
        monkeypatch.setattr(session_resources, 'sample_session_memory', lambda _: at_limit)
        assert check_resources(limits, manifest) == at_limit
