from __future__ import annotations

import multiprocessing
import os
import signal
import sys
import time
from collections.abc import Callable
from dataclasses import dataclass
from multiprocessing.connection import Connection
from typing import Literal

from app.errors import JobError
from app.session_resources import discover_owned, process_identity, stop_owned

CLEANUP_SECONDS = 15
RENEWAL_INTERVAL_SECONDS = 10
RENEWAL_ACK_TIMEOUT_SECONDS = 35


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


def _renew(renew: Callable[[], bool], first_check: float, interval: float, acknowledgements: Connection) -> None:
    with acknowledgements:
        time.sleep(max(0, first_check - time.monotonic()))
        while renew():
            acknowledgements.send(time.monotonic())
            time.sleep(interval)


def _stop(process, renewal, deadline: float) -> bool:
    owned = []
    processes = (process,) if renewal is None else (process, renewal)
    stopped = True
    try:
        if sys.platform.startswith("linux"):
            owner = process_identity(process.pid)
            owned = discover_owned(None, [owner] if owner else [], session=process.pid)
        for child in processes:
            if child.is_alive():
                child.terminate()
        grace = min(deadline, time.monotonic() + 2)
        for child in processes:
            child.join(max(0, grace - time.monotonic()))
        if sys.platform.startswith("linux"):
            owned = list(set(owned + discover_owned(None, owned, session=process.pid)))
        for child in processes:
            if child.is_alive():
                child.kill()
        if owned:
            stop_owned(owned, deadline=deadline)
    except (JobError, OSError):
        stopped = False
    finally:
        for child in processes:
            child.join(max(0, deadline - time.monotonic()))
            if child.is_alive():
                stopped = False
            else:
                child.close()
    return stopped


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
    started = time.monotonic()
    deadline = started + timeout_sec
    first_check = started + RENEWAL_INTERVAL_SECONDS
    context = multiprocessing.get_context("spawn")
    process = context.Process(target=_run, args=(target, args))
    process.start()
    renewal = None
    acknowledgements = None
    acknowledge_by = first_check + RENEWAL_ACK_TIMEOUT_SECONDS
    try:
        if renew is not None and first_check < deadline:
            acknowledgements, sender = context.Pipe(duplex=False)
            with sender:
                child = context.Process(target=_renew, args=(renew, first_check, RENEWAL_INTERVAL_SECONDS, sender))
                child.start()
                renewal = child
        while True:
            now = time.monotonic()
            if not process.is_alive():
                reason = "finished" if process.exitcode == 0 else "crashed"
                break
            if now >= deadline:
                reason = "timed_out"
                break
            if cancelled is not None and cancelled():
                reason = "cancelled"
                break
            if renewal is not None and acknowledgements is not None:
                if acknowledgements.poll():
                    try:
                        acknowledged_at = acknowledgements.recv()
                    except EOFError:
                        reason = "lease_lost"
                        break
                    acknowledge_by = acknowledged_at + RENEWAL_INTERVAL_SECONDS + RENEWAL_ACK_TIMEOUT_SECONDS
                if not renewal.is_alive() or now >= acknowledge_by:
                    reason = "lease_lost"
                    break
            process.join(min(0.2, deadline - now))
    finally:
        stopped = _stop(process, renewal, time.monotonic() + CLEANUP_SECONDS)
        if acknowledgements is not None:
            acknowledgements.close()
    return AttemptResult(reason, stopped)
