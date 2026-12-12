import os
import subprocess
import sys
from dataclasses import replace

import pytest

from app.errors import JobError
from app.session_resources import SessionLimits, SessionManifest, cleanup_owned_session, process_identity, reap_abandoned_sessions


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
