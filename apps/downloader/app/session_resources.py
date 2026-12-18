"""Resource ceilings and cleanup restricted to an identified source attempt."""
from __future__ import annotations

import json
import logging
import os
import shutil
import signal
import threading
import time
from dataclasses import asdict, dataclass, field
from pathlib import Path

from app.errors import JobError
from app.observability import emit

MiB = 1024 ** 2
GiB = 1024 ** 3
log = logging.getLogger(__name__)


def resource_error(reason='CAPACITY', *, phase: str | None = None):
    return JobError('RESOURCE_LIMIT', 'Source processing capacity is unavailable.', True, reason=reason, phase=phase)


@dataclass(frozen=True)
class SessionLimits:
    root: Path
    disk_path: Path | None = None
    reserve_bytes: int = GiB
    profile_bytes: int = 32 * MiB
    staging_bytes: int = 512 * MiB
    pss_bytes: int = 1536 * MiB
    min_memory_bytes: int = 950 * MiB
    bootstrap_sec: float = 120
    heartbeat_sec: float = 10
    poll_sec: float = 1

    def __post_init__(self):
        if (not 0 < self.bootstrap_sec <= 120 or not 0 < self.heartbeat_sec <= 15
                or not 0 < self.poll_sec <= self.heartbeat_sec or self.reserve_bytes < GiB
                or min(self.profile_bytes, self.staging_bytes, self.pss_bytes) <= 0):
            raise ValueError('Invalid source supervision limits')


def available_disk(path: Path) -> int:
    while not path.exists():
        path = path.parent
    return shutil.disk_usage(path).free


def available_memory() -> int:
    available = int(next(line.split()[1] for line in Path('/proc/meminfo').read_text().splitlines()
                         if line.startswith('MemAvailable:'))) * 1024
    try:
        maximum = Path('/sys/fs/cgroup/memory.max').read_text().strip()
        if maximum != 'max':
            available = min(available, int(maximum) - int(Path('/sys/fs/cgroup/memory.current').read_text()))
    except FileNotFoundError:
        pass
    return available


def ensure_capacity(limits: SessionLimits) -> None:
    if available_disk(limits.disk_path or limits.root) < limits.reserve_bytes + limits.profile_bytes + limits.staging_bytes:
        raise resource_error()
    if limits.min_memory_bytes and available_memory() < limits.min_memory_bytes:
        raise resource_error()


@dataclass(frozen=True)
class ProcessIdentity:
    pid: int
    started: str
    group: int
    session: int


def process_identity(pid: int) -> ProcessIdentity | None:
    try:
        data = Path(f'/proc/{pid}/stat').read_text()
        fields = data[data.rfind(')') + 2:].split()
        if fields[0] in ('Z', 'X'):
            return None
        return ProcessIdentity(pid, fields[19], int(fields[2]), int(fields[3]))
    except (FileNotFoundError, ProcessLookupError, PermissionError):
        return None


def is_alive(identity: ProcessIdentity | None) -> bool:
    return identity is not None and process_identity(identity.pid) == identity


def discover_owned(profile: Path | None, seeds: list[ProcessIdentity], *, session: int | None = None) -> list[ProcessIdentity]:
    """Find descendants and exact-profile Chrome/MCP groups, never a PID by name alone."""
    records = {}
    seed_identities = set(seeds)
    matched: set[int] = set()
    chrome = '/opt/chrome/chrome-linux64/chrome'
    for entry in Path('/proc').iterdir():
        if not entry.name.isdigit():
            continue
        ident = process_identity(int(entry.name))
        if ident is None:
            continue
        try:
            argv = (entry/'cmdline').read_bytes().decode(errors='replace').split('\0') if profile is not None else []
            stat = (entry/'stat').read_text()
            parent = int(stat[stat.rfind(')')+2:].split()[1])
        except (FileNotFoundError, ProcessLookupError, PermissionError):
            continue
        if process_identity(ident.pid) != ident:
            continue
        records[ident.pid] = (ident, parent)
        if ident in seed_identities or ident.session == session:
            matched.add(ident.pid)
        if profile is None:
            continue
        def argument(name, argv=argv):
            inline = next((a[len(name)+1:] for a in argv if a.startswith(name+'=')), None)
            if inline is not None:
                return inline
            return argv[argv.index(name)+1] if name in argv and argv.index(name)+1 < len(argv) else None
        if argv and argv[0] == chrome and argument('--user-data-dir') == str(profile):
            matched.add(ident.pid)
        if argv and argv[0] == str(Path(chrome).parent/'chrome_crashpad_handler'):
            database = argument('--database')
            if database and Path(database).is_relative_to(profile):
                matched.add(ident.pid)
        if any(a.endswith('/chrome-devtools-mcp/out/Default/gen/src/bin/chrome-devtools-mcp.js') for a in argv) and argument('--userDataDir') == str(profile):
            matched.add(ident.pid)
    while True:
        added = {pid for pid, (_, parent) in records.items() if parent in matched} - matched
        if not added:
            break
        matched.update(added)
    groups = {(records[pid][0].group, records[pid][0].session) for pid in matched if pid in records}
    return [item for item, _ in records.values() if (item.group, item.session) in groups and item.group != os.getpgrp()]


def stop_owned(identities: list[ProcessIdentity], *, deadline: float = float("inf")) -> None:
    for sig, grace in ((signal.SIGTERM, .7), (signal.SIGKILL, 1.0)):
        groups = {item.group for item in identities if is_alive(item) and item.group > 1 and item.group != os.getpgrp()}
        for group in groups:
            try:
                os.killpg(group, sig)
            except ProcessLookupError:
                pass
        until = min(deadline, time.monotonic() + grace)
        while any(is_alive(item) for item in identities) and time.monotonic() < until:
            time.sleep(max(0, min(.02, until - time.monotonic())))
        if not any(is_alive(item) for item in identities):
            return
    raise JobError('INTERNAL', 'Source session cleanup did not finish.', reason='BROWSER_CLEANUP')


@dataclass
class SessionManifest:
    directory: Path
    owner: ProcessIdentity
    owned: list[ProcessIdentity] = field(default_factory=list)
    _lock: threading.RLock = field(default_factory=threading.RLock, repr=False)

    def save(self):
        with self._lock:
            if self.directory.is_symlink():
                raise resource_error('UNSAFE_SESSION_PATH')
            path = self.directory/'session.json'
            temporary = self.directory/'session.json.tmp'
            data = {'owner': asdict(self.owner), 'owned': [asdict(item) for item in self.owned]}
            fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
            with os.fdopen(fd, 'w') as file:
                json.dump(data, file)
            temporary.replace(path)

    def register(self, identity: ProcessIdentity):
        with self._lock:
            if identity is not None and identity not in self.owned:
                self.owned.append(identity)
            self.save()

    def refresh(self):
        with self._lock:
            for item in discover_owned(self.directory/'profile', self.owned):
                if item not in self.owned:
                    self.owned.append(item)
            self.save()


def tree_bytes(path: Path) -> int:
    total = 0
    if not path.exists():
        return total
    for base, _, files in os.walk(path, followlinks=False):
        for name in files:
            try:
                total += (Path(base)/name).lstat().st_size
            except (FileNotFoundError, ProcessLookupError):
                pass
    return total


@dataclass(frozen=True)
class SessionMemorySample:
    pss_bytes: int
    complete: bool


def _read_pss_bytes(pid: int) -> int:
    for line in Path(f'/proc/{pid}/smaps_rollup').read_text(encoding='ascii').splitlines():
        if line.startswith('Pss:'):
            fields = line.removeprefix('Pss:').split()
            if len(fields) == 2 and fields[0].isdecimal() and fields[1] == 'kB':
                return int(fields[0]) * 1024
            break
    raise ValueError('Invalid PSS reading')


def sample_session_memory(identities: list[ProcessIdentity]) -> SessionMemorySample:
    total = 0
    complete = True
    for identity in set(identities):
        if not is_alive(identity):
            continue
        try:
            pss_bytes = _read_pss_bytes(identity.pid)
        except (OSError, ValueError):
            if is_alive(identity):
                complete = False
            continue
        if is_alive(identity):
            total += pss_bytes
    return SessionMemorySample(total, complete)


def memory_log_fields(limits: SessionLimits, sample: SessionMemorySample) -> dict[str, int]:
    fields = {'session_pss_bytes': sample.pss_bytes, 'session_pss_limit_bytes': limits.pss_bytes}
    for name, filename in (
        ('cgroup_memory_bytes', 'memory.current'),
        ('cgroup_memory_limit_bytes', 'memory.max'),
    ):
        try:
            fields[name] = int(Path('/sys/fs/cgroup', filename).read_text())
        except (OSError, ValueError):
            continue
    return fields


def check_resources(limits: SessionLimits, manifest: SessionManifest, *,
                    phase: str | None = None) -> SessionMemorySample:
    manifest.refresh()
    if available_disk(limits.disk_path or limits.root) < limits.reserve_bytes:
        raise resource_error('DISK_LIMIT')
    if tree_bytes(manifest.directory/'profile') > limits.profile_bytes:
        raise resource_error('PROFILE_LIMIT')
    if tree_bytes(manifest.directory/'staging') > limits.staging_bytes:
        raise resource_error('STAGING_LIMIT')
    sample = sample_session_memory(manifest.owned)
    if sample.complete and sample.pss_bytes > limits.pss_bytes:
        emit(log, 'source.memory.limit', level=logging.WARNING, phase=phase, reason='MEMORY_LIMIT',
             **memory_log_fields(limits, sample))
        raise resource_error('MEMORY_LIMIT', phase=phase)
    return sample


def cleanup_owned_session(root: Path, manifest: SessionManifest) -> None:
    path = manifest.directory
    if (root.is_symlink() or path.is_symlink() or path.parent.resolve() != root.resolve()
            or not path.name.startswith('session-') or not shutil.rmtree.avoids_symlink_attacks):
        raise resource_error('UNSAFE_SESSION_PATH')
    if manifest.owner.pid != os.getpid() and is_alive(manifest.owner):
        raise resource_error('SESSION_ACTIVE')
    if not path.exists():
        return
    manifest.refresh()
    stop_owned(manifest.owned)
    shutil.rmtree(path)


def reap_abandoned_sessions(root: Path):
    if root.is_symlink():
        raise resource_error('UNSAFE_SESSION_PATH')
    if not root.exists():
        return
    for path in root.glob('session-*'):
        if path.is_symlink() or not path.is_dir():
            continue
        state = path/'session.json'
        if state.is_symlink() or not state.is_file():
            continue
        try:
            if state.stat().st_size > 64 * 1024:
                continue
            data = json.loads(state.read_text())
            manifest = SessionManifest(path, ProcessIdentity(**data['owner']), [ProcessIdentity(**item) for item in data['owned']])
            if not is_alive(manifest.owner):
                cleanup_owned_session(root, manifest)
        except (ValueError, TypeError, KeyError):
            continue
