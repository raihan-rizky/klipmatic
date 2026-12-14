"""Fail before taking jobs if the pinned source runtime cannot be used."""
import json
import os
import subprocess
import sys
from pathlib import Path

from app.browser_protocol import session_error
from app.session_resources import SessionLimits, ensure_capacity
from app.source_provider import direct_env


def source_limits():
    return SessionLimits(root=Path(os.environ.get('SOURCE_SESSION_ROOT', '/tmp/klipmatic-source-sessions')), heartbeat_sec=5)


def validate_source_runtime(*, check_capacity: bool = True):
    if not os.environ.get('CLIPROXY_SESSION_CONFIG_FILE'):
        raise session_error('PROXY_CONFIG')
    if sys.platform != 'linux':
        raise session_error('UNSUPPORTED_PLATFORM')
    if os.environ.get('SOURCE_SESSION_MODE', 'always') != 'always':
        raise session_error('BROWSER_CONFIG')
    try:
        result = subprocess.run(['/usr/local/bin/node', str(Path(__file__).resolve().parents[1]/'browser-runtime/preflight.mjs')],
            capture_output=True, text=True, timeout=15, env=direct_env(os.environ), check=False)
        data = json.loads(result.stdout)
        if result.returncode or data != {'ok': True}:
            reason = data.get('reason') if isinstance(data, dict) else None
            raise session_error(reason if reason in {'PROXY_CONFIG', 'BROWSER_CONFIG'} else 'BROWSER_CONFIG')
    except (OSError, ValueError, subprocess.TimeoutExpired):
        raise session_error('BROWSER_CONFIG') from None
    if check_capacity:
        ensure_capacity(source_limits())
