"""One supervised source session per worker; direct transfer outlives source access."""
from __future__ import annotations

import logging
import os
import subprocess
import sys
import threading
import time
import uuid
from contextlib import contextmanager
from contextvars import copy_context
from pathlib import Path

import psycopg

from app.browser_protocol import BrowserRunner, SessionRequest, session_error
from app.errors import JobError, StaleAttempt
from app.job_execution import (
    excluded_egress,
    record_egress,
    record_phase,
    remaining_source_leases,
)
from app.observability import emit
from app.session_resources import (
    SessionLimits,
    SessionManifest,
    check_resources,
    cleanup_owned_session,
    ensure_capacity,
    memory_log_fields,
    process_identity,
    reap_abandoned_sessions,
    stop_owned,
)

_slot = threading.BoundedSemaphore(1)
_pending_cleanup: list[SessionManifest] = []
log = logging.getLogger(__name__)


class DownloadContext:
    __slots__ = (
        '_children',
        '_closed',
        '_deadline',
        '_failure',
        '_handle',
        '_lock',
        '_manifest',
        '_ready',
        '_request',
        '_runner',
        '_source_closed',
        '_transfer',
    )

    def __init__(self, request, runner, manifest):
        self._request, self._runner, self._manifest = request, runner, manifest
        self._ready = self._handle = self._deadline = self._failure = None
        self._closed = self._source_closed = False
        self._lock = threading.RLock()
        self._children = []
        self._transfer = {'body_bytes': 0, 'status_counts': {}}

    def __repr__(self):
        return 'DownloadContext(<private>)'

    @property
    def proxy_url(self):
        return self._ready.proxy_url

    @property
    def cookie_file(self):
        return self._ready.cookie_file

    @property
    def user_agent(self):
        return self._ready.user_agent

    @property
    def egress_fingerprint(self):
        return self._ready.egress_fingerprint

    @property
    def expires_at(self):
        return self._ready.expires_at

    @property
    def extractor_args(self):
        return self._ready.extractor_args

    @property
    def resolved_url(self):
        return self._ready.resolved_url

    @property
    def staging_dir(self):
        return self._manifest.directory/'staging'

    @property
    def source_closed(self):
        return self._source_closed

    def record_transfer(self, *, status=None, body_bytes=0):
        """Only numbers cross this observation boundary; URLs/headers stay private."""
        with self._lock:
            if status is not None:
                counts = self._transfer['status_counts']
                counts[str(status)] = counts.get(str(status), 0)+1
            self._transfer['body_bytes'] += body_bytes

    @property
    def transfer_metrics(self):
        with self._lock:
            return {'body_bytes': self._transfer['body_bytes'], 'status_counts': dict(self._transfer['status_counts'])}

    def check_active(self):
        if self._failure is not None:
            raise self._failure
        if self._closed:
            raise session_error('SESSION_CANCELLED')
        if self._deadline is not None and time.monotonic() >= self._deadline:
            raise session_error('SESSION_EXPIRED')

    def check_source(self):
        self.check_active()
        if self._source_closed:
            raise session_error('SESSION_CANCELLED')

    def operation_timeout(self, maximum):
        self.check_active()
        return min(maximum, self._deadline-time.monotonic())

    def metadata_fetch(self, url):
        self.check_source()
        if url != self._request.url:
            raise session_error('BROWSER_CONFIG')
        try:
            result = self._handle.metadata(url)
        except JobError as error:
            if self._failure is not None and error.reason in {'SESSION_CANCELLED', 'BROWSER_UNAVAILABLE'}:
                raise self._failure from None
            raise
        self.check_active()
        return result

    def proxy_retry_after(self, status):
        self.check_source()
        return self._handle.proxy_retry_after(status)

    def close_source(self):
        with self._lock:
            if self._source_closed:
                return
            self._runner.cancel()
            self._source_closed = True

    def register_process(self, process):
        identity = process_identity(process.pid)
        try:
            with self._lock:
                self.check_active()
                if identity is None and process.poll() is not None:
                    return
                if identity is None or identity.group != process.pid or identity.session != process.pid:
                    raise session_error('BROWSER_CONFIG')
                self._children.append(process)
                self._manifest.register(identity)
        except BaseException:
            # A subprocess may finish spawning just after cancellation. It is
            # still owned by this caller and must not escape supervision.
            if identity is not None and identity.group == process.pid and identity.session == process.pid:
                stop_owned([identity])
            elif process.poll() is None:
                process.terminate()
            process.wait(timeout=2)
            raise

    def _cancel(self, failure):
        with self._lock:
            if self._failure is None:
                self._failure = failure
        self.close_source()
        stop_owned(self._manifest.owned)


@contextmanager
def source_session(request: SessionRequest, *, runner: BrowserRunner, limits: SessionLimits,
                   heartbeat, observe):
    """Callbacks must use bounded, dedicated DB connections, never the handler transaction."""
    if sys.platform != 'linux':
        raise session_error('UNSUPPORTED_PLATFORM')
    while not _slot.acquire(timeout=min(1, limits.heartbeat_sec)):
        heartbeat()
    manifest = context = monitor = None
    stop = threading.Event()
    raised = None
    started = time.monotonic()
    try:
        heartbeat()
        for pending in tuple(_pending_cleanup):
            cleanup_owned_session(pending.directory.parent, pending)
            _pending_cleanup.remove(pending)
        ensure_capacity(limits)
        if limits.root.is_symlink():
            raise session_error('BROWSER_CONFIG')
        limits.root.mkdir(parents=True, exist_ok=True)
        directory = limits.root/f'session-{uuid.uuid4().hex}'
        directory.mkdir(mode=0o700)
        (directory/'staging').mkdir(mode=0o700)
        manifest = SessionManifest(directory, process_identity(os.getpid()))
        manifest.save()
        context = DownloadContext(request, runner, manifest)

        def supervise():
            last = time.monotonic()
            partial_samples = 0
            try:
                while not stop.wait(limits.poll_sec):
                    context.check_active()
                    if context._ready is None and time.monotonic() - started >= limits.bootstrap_sec:
                        raise session_error('BROWSER_TIMEOUT')
                    manifest.register(getattr(runner, 'identity', None))
                    phase = 'bootstrap'
                    if context._ready is not None:
                        phase = 'direct_media' if context.source_closed else 'source'
                    sample = check_resources(limits, manifest, phase=phase)
                    if sample.complete:
                        if partial_samples:
                            emit(log, 'source.memory.sample', status='complete', phase=phase,
                                 **memory_log_fields(limits, sample))
                        partial_samples = 0
                    else:
                        partial_samples += 1
                        if partial_samples == 1:
                            emit(log, 'source.memory.sample', level=logging.WARNING, status='partial',
                                 reason='PSS_SAMPLE_UNAVAILABLE', phase=phase,
                                 **memory_log_fields(limits, sample))
                        if partial_samples >= 3:
                            failure = session_error('BROWSER_UNAVAILABLE')
                            failure.phase = phase
                            raise failure
                    if time.monotonic()-last >= limits.heartbeat_sec:
                        last = time.monotonic()
                        heartbeat()
            except BaseException as error:  # noqa: BLE001 - propagate supervisor failures to the owner
                try:
                    context._cancel(error)
                except BaseException:  # noqa: BLE001 - preserve the original supervised failure
                    emit(log, 'source.cleanup.failed', reason='BROWSER_CLEANUP')

        monitor = threading.Thread(target=copy_context().run, args=(supervise,),
                                   name='source-session-supervisor', daemon=True)
        monitor.start()
        reap_abandoned_sessions(limits.root)
        observe('phase', {'phase': 'preparing'})

        def event(name, data):
            context.check_active()
            manifest.register(getattr(runner, 'identity', None))
            observe(name, data)

        handle = runner.start(request, directory/'profile', timeout_sec=limits.bootstrap_sec-(time.monotonic()-started), on_event=event)
        context._handle, context._ready = handle, handle.ready
        context._deadline = time.monotonic() + handle.ready.expires_at - time.time() - 60
        context.check_active()
        observe('phase', {'phase': 'resolving'})
        yield context
        context.check_active()
    except BaseException as error:
        raised = error
        if context is None or context._ready is None:
            if context is not None and context._failure is not None and isinstance(error, Exception):
                if isinstance(error, subprocess.TimeoutExpired) or getattr(error, 'reason', None) == 'BROWSER_CLEANUP':
                    emit(log, 'source.cleanup.failed', level=logging.WARNING, reason='BROWSER_CLEANUP')
                raised = context._failure
            if isinstance(raised, JobError) and raised.phase is None:
                raised.phase = 'bootstrap'
        if raised is not error:
            raise raised from None
        raise
    finally:
        stop.set()
        cleanup_error = None
        try:
            if context is not None:
                context.close_source()
            else:
                runner.cancel()
            if monitor is not None:
                monitor.join(timeout=10)
                if monitor.is_alive():
                    raise session_error('BROWSER_CLEANUP')
            if manifest is not None:
                cleanup_owned_session(limits.root, manifest)
            if context is not None:
                for process in context._children:
                    process.wait(timeout=2)
        except BaseException as error:
            cleanup_error = error
            if manifest is not None and manifest.directory.exists() and manifest not in _pending_cleanup:
                _pending_cleanup.append(manifest)
            emit(log, 'source.cleanup.failed', reason='BROWSER_CLEANUP')
        finally:
            if context is not None:
                context._closed = True
            _slot.release()
        if raised is None:
            if context is not None and context._failure is not None:
                raise context._failure
            if cleanup_error is not None:
                raise cleanup_error


@contextmanager
def job_source_session(conn, job, url, *, runner=None, limits=None):
    """Bind a claimed job to private state without sharing its transaction/thread."""
    if not job.worker_id or job.attempts < 1:
        raise StaleAttempt('Source access requires a claimed job')
    dsn = conn.info.dsn
    password = conn.info.password  # psycopg intentionally omits it from info.dsn.

    @contextmanager
    def state_connection():
        try:
            with psycopg.connect(dsn, password=password, prepare_threshold=None, connect_timeout=3,
                    options='-c statement_timeout=5000 -c lock_timeout=2000',
                    keepalives_idle=5, keepalives_interval=2, keepalives_count=2, tcp_user_timeout=5000) as state:
                yield state
        except psycopg.Error:
            raise JobError('INTERNAL', 'Source session state is unavailable.', reason='STATE_UNAVAILABLE') from None

    def beat():
        with state_connection() as state:
            row = state.execute('''update jobs set locked_at=clock_timestamp(),updated_at=now()
                where id=%s and locked_by=%s and attempts=%s and status='running'
                    and (worker_deadline_at is null or worker_deadline_at > clock_timestamp()) returning id''',
                (job.id, job.worker_id, job.attempts)).fetchone()
            if row is None:
                raise StaleAttempt('Source job lease was reclaimed')

    def observe(event, data):
        with state_connection() as state:
            if event == 'lease_verified':
                record_egress(state, job, data['egressFingerprint'])
                emit(log, 'source.lease_verified')
            elif event == 'phase':
                record_phase(state, job, data['phase'])
                emit(log, 'source.phase', phase=data['phase'])
            else:
                raise session_error('PROTOCOL')

    with state_connection() as state:
        exclusions = excluded_egress(state, job)
        remaining = remaining_source_leases(state, job)
    if remaining < 1:
        raise JobError('INTERNAL', 'Source session lease budget exhausted.', True, reason='PROXY_UNAVAILABLE')
    request = SessionRequest(job.id, job.attempts, job.worker_id, url, exclusions, min(2, remaining))
    if limits is None:
        root = Path(os.environ.get('SOURCE_SESSION_ROOT', '/tmp/klipmatic-source-sessions'))
        limits = SessionLimits(root=root, heartbeat_sec=5)
    runner = runner or BrowserRunner()
    try:
        with source_session(request, runner=runner, limits=limits, heartbeat=beat, observe=observe) as session:
            yield session
    finally:
        # Count closed relay traffic even for failed downloads. Direct media transfers
        # bypass the paid relay and are tracked independently by DownloadContext.
        proxy_bytes = getattr(runner, 'proxy_bytes', 0)
        if proxy_bytes:
            try:
                with state_connection() as state:
                    period, = state.execute('select generation_period()').fetchone()
                    state.execute('''update generation_periods set proxy_bytes=proxy_bytes+%s
                        where starts=%s''', (proxy_bytes, period))
            except JobError:
                emit(log, 'source.traffic.unavailable', level=logging.WARNING)
