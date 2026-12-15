"""Fail before taking jobs if the pinned source runtime cannot be used."""
import json
import logging
import os
import subprocess
import sys
from pathlib import Path
from time import monotonic

from app.browser_protocol import session_error
from app.observability import elapsed_ms, emit
from app.session_resources import SessionLimits, ensure_capacity
from app.source_provider import direct_env

log = logging.getLogger(__name__)
PREFLIGHT_ATTEMPT_SECONDS = (75, 195)


def source_limits():
    return SessionLimits(root=Path(os.environ.get('SOURCE_SESSION_ROOT', '/tmp/klipmatic-source-sessions')), heartbeat_sec=5)


def validate_source_runtime(*, check_capacity: bool = True):
    if not os.environ.get('CLIPROXY_SESSION_CONFIG_FILE'):
        raise session_error('PROXY_CONFIG')
    if sys.platform != 'linux':
        raise session_error('UNSUPPORTED_PLATFORM')
    if os.environ.get('SOURCE_SESSION_MODE', 'always') != 'always':
        raise session_error('BROWSER_CONFIG')

    script = Path(__file__).resolve().parents[1] / 'browser-runtime' / 'preflight.mjs'
    env = direct_env(os.environ)
    for attempt, timeout in enumerate(PREFLIGHT_ATTEMPT_SECONDS, start=1):
        started = monotonic()
        try:
            result = subprocess.run(
                ['/usr/bin/timeout', '--kill-after=5s', f'{timeout}s', '/usr/local/bin/node', str(script)],
                capture_output=True, text=True, timeout=timeout + 10, env=env, check=False,
            )
            if result.returncode not in (124, 137):
                data = json.loads(result.stdout)
                if result.returncode == 0 and data == {'ok': True}:
                    break
                if isinstance(data, dict) and data.get('reason') == 'PROXY_CONFIG':
                    raise session_error('PROXY_CONFIG')
                raise session_error('BROWSER_CONFIG')
        except subprocess.TimeoutExpired:
            pass
        except (OSError, ValueError):
            raise session_error('BROWSER_CONFIG') from None

        if attempt < len(PREFLIGHT_ATTEMPT_SECONDS):
            emit(log, 'worker.startup.retry', level=logging.WARNING, service='media-worker',
                 reason='BROWSER_TIMEOUT', attempt=attempt, timeout_sec=timeout, duration_ms=elapsed_ms(started))
    else:
        raise session_error('BROWSER_TIMEOUT')

    if check_capacity:
        ensure_capacity(source_limits())
