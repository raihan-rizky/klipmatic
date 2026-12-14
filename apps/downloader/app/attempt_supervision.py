from __future__ import annotations

import multiprocessing
import os
import signal
import sys
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Literal

from app.errors import JobError
from app.session_resources import discover_owned, process_identity, stop_owned


@dataclass(frozen=True)
class AttemptResult:
    reason: Literal["finished", "timed_out", "cancelled", "lease_lost", "crashed"]
    stopped: bool


def _interrupt(*_):
    raise SystemExit(1)


def _run(target, args):
    if hasattr(os, "setsid"):
        os.setsid()
        signal.signal(signal.SIGTERM, _interrupt)
    target(*args)


def _stop(process) -> bool:
    owner = process_identity(process.pid) if sys.platform.startswith("linux") else None
    owned = discover_owned(None, [owner]) if owner is not None else []
    if process.is_alive():
        process.terminate()
        process.join(2)
    if process.is_alive():
        process.kill()
        process.join(2)
    if owned:
        try:
            stop_owned(owned)
        except JobError:
            return False
    return not process.is_alive()


def supervise_attempt(
    target: Callable,
    args: tuple,
    timeout_sec: float,
    *,
    renew: Callable[[], bool] | None = None,
    cancelled: Callable[[], bool] | None = None,
) -> AttemptResult:
    if timeout_sec <= 0:
        return AttemptResult("timed_out", True)
    deadline = time.monotonic() + timeout_sec
    next_check = time.monotonic() + 10
    process = multiprocessing.get_context("spawn").Process(target=_run, args=(target, args))
    process.start()
    try:
        while process.is_alive():
            now = time.monotonic()
            if now >= deadline:
                return AttemptResult("timed_out", _stop(process))
            if cancelled is not None and cancelled():
                return AttemptResult("cancelled", _stop(process))
            if renew is not None and now >= next_check:
                if not renew():
                    return AttemptResult("lease_lost", _stop(process))
                next_check = time.monotonic() + 10
            process.join(min(0.2, deadline - now))
        return AttemptResult("finished" if process.exitcode == 0 else "crashed", True)
    finally:
        if process.is_alive():
            _stop(process)
        if not process.is_alive():
            process.close()
