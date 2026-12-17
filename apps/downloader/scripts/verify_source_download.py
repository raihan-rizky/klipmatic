"""One bounded operator check of production source access and VPS-direct media.

No database access, queue retries, account diagnostics or private URL output.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import re
import socket
import threading
import time
import uuid
from pathlib import Path
from urllib.parse import urlsplit

from app import ytdlp
from app.browser_protocol import BrowserRunner, SessionRequest
from app.errors import JobError
from app.ffmpeg import probe_media, sha256_file
from app.session_resources import discover_owned, is_alive, tree_bytes
from app.source_provider import direct_env
from app.source_runtime import source_limits, validate_source_runtime
from app.source_session import source_session
from app.source_urls import source_access_url
from app.subprocesses import run_command

MAX_SEGMENT_SECONDS = 120


def _decode(path, kind, seconds, session):
    info = probe_media(path, session=session)
    if (info.media_type != kind or not info.has_audio or not info.duration_sec
            or not math.isfinite(info.duration_sec) or abs(info.duration_sec-seconds) > .5):
        raise JobError('INTERNAL', 'Sample media is invalid.', reason='MEDIA_INVALID')
    result = run_command(['ffmpeg', '-nostdin', '-v', 'error', '-xerror', '-err_detect', 'explode',
        '-protocol_whitelist', 'file,pipe', '-i', str(path), '-threads', '1', '-f', 'null', '-'],
        tool='ffmpeg', operation='verify_source_media', timeout_sec=90,
        env=direct_env(os.environ), session=session)
    if result.returncode:
        raise JobError('INTERNAL', 'Sample decode failed.', reason='MEDIA_INVALID')
    return {'decoded': True, 'bytes': path.stat().st_size, 'duration_sec': info.duration_sec,
            'sha256': sha256_file(path)}


def verify(url, *, audio_seconds=5, segment_start=0, segment_seconds=1, runner=None, limits=None,
           excluded_egress=(), on_lease=None):
    if audio_seconds is not None and (not isinstance(audio_seconds, (int, float)) or not 0 < audio_seconds <= 60):
        raise ValueError('Audio duration must be greater than zero and at most 60 seconds')
    if not isinstance(segment_seconds, (int, float)) or not 0 < segment_seconds <= MAX_SEGMENT_SECONDS:
        raise ValueError(f'Video duration must be greater than zero and at most {MAX_SEGMENT_SECONDS} seconds')
    if not isinstance(segment_start, (int, float)) or not 0 <= segment_start <= ytdlp.MAX_DURATION_SEC - segment_seconds:
        raise ValueError('The video segment must be within the supported source duration')
    segment_end = segment_start + segment_seconds
    injected = runner is not None
    runner = runner or BrowserRunner()
    limits = limits or source_limits()
    revision = os.environ.get('SOURCE_REVISION', '')
    report = {'ok': False, 'revision': revision if re.fullmatch(r'[0-9a-f]{7,40}', revision) else 'unknown',
        'provider': 'cliproxy', 'attempt_count': 1, 'fixture': injected, 'media': {},
        'browser_closed_before_extraction': False, 'source_closed_before_media': False,
        'segment': {'start_sec': segment_start, 'end_sec': segment_end}, 'transport': 'vps-direct',
        'resources': {'profile_peak_bytes': 0, 'staging_peak_bytes': 0, 'cgroup_peak_bytes': 0}}
    started = time.monotonic()
    stopped = threading.Event()
    session = None
    monitor = None
    baseline = set(limits.root.glob('session-*'))

    def sample():
        resources = report['resources']
        for directory in set(limits.root.glob('session-*'))-baseline:
            resources['profile_peak_bytes'] = max(resources['profile_peak_bytes'], tree_bytes(directory/'profile'))
            resources['staging_peak_bytes'] = max(resources['staging_peak_bytes'], tree_bytes(directory/'staging'))
        try:
            resources['cgroup_peak_bytes'] = max(resources['cgroup_peak_bytes'], int(Path('/sys/fs/cgroup/memory.peak').read_text()))
        except (OSError, ValueError):
            pass

    def watch():
        while not stopped.wait(.25):
            sample()

    def observe(event, data):
        if event == 'lease_verified':
            report['lease_verified'] = True
            if on_lease:
                on_lease(data['egressFingerprint'])

    try:
        if not injected:
            validate_source_runtime()
        monitor = threading.Thread(target=watch, name='source-verifier-resources', daemon=True)
        monitor.start()
        url = source_access_url(url)
        request = SessionRequest('verifier-'+uuid.uuid4().hex, 1, 'operator-verifier', url, tuple(excluded_egress))
        with source_session(request, runner=runner, limits=limits, heartbeat=sample, observe=observe) as session:
            report['browser_closed_before_extraction'] = not discover_owned(session.cookie_file.parent, [])
            if not report['browser_closed_before_extraction']:
                raise JobError('INTERNAL', 'Chrome is still running before extraction.', True, reason='BROWSER_CLEANUP')
            audio = ytdlp.resolve_media(url, kind='audio', session=session) if audio_seconds is not None else None
            video = ytdlp.resolve_media(url, kind='video', session=session)
            session.close_source()
            relay = urlsplit(session.proxy_url)
            with socket.socket() as connection:
                connection.settimeout(1)
                relay_closed = connection.connect_ex((relay.hostname, relay.port)) != 0
            report['source_closed_before_media'] = session.source_closed and relay_closed and not is_alive(getattr(runner, 'identity', None))
            if not report['source_closed_before_media']:
                raise JobError('INTERNAL', 'Source cleanup failed.', True, reason='BROWSER_CLEANUP')
            if audio_seconds is not None:
                output = ytdlp.download_audio(url, session.staging_dir/'audio.webm', lambda _: None,
                    session=session, media=audio, limit_sec=audio_seconds)
                report['media']['audio'] = _decode(output, 'audio', audio_seconds, session)
            output = ytdlp.download_section(url, segment_start, segment_end, session.staging_dir/'video.mp4',
                session=session, media=video)
            report['media']['video'] = _decode(output, 'video', segment_seconds, session)
            sample()
        report['ok'] = True
    except JobError as error:
        report.update(error_code=error.code, reason=error.reason, http_status=error.http_status, phase=error.phase,
            response_from=error.response_from,
            retry_after=error.retry_after.isoformat() if error.retry_after else None)
    except Exception:  # noqa: BLE001 - operator reports must never contain private diagnostics
        report.update(error_code='INTERNAL', reason='VERIFICATION_FAILED')
    finally:
        stopped.set()
        if monitor:
            monitor.join(timeout=2)
        remaining = len(set(limits.root.glob('session-*'))-baseline)
        live = sum(is_alive(identity) for identity in session._manifest.owned) if session else int(is_alive(getattr(runner, 'identity', None)))
        report['cleanup'] = {'ok': remaining == live == 0, 'session_directories_remaining': remaining, 'owned_processes_remaining': live}
        report['transfer'] = session.transfer_metrics if session else {'body_bytes': 0, 'status_counts': {}}
        report['elapsed_sec'] = round(time.monotonic()-started, 3)
        report['ok'] = report['ok'] and report['cleanup']['ok']
    return report


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--url', required=True)
    parser.add_argument('--report', type=Path, required=True)
    audio = parser.add_mutually_exclusive_group()
    audio.add_argument('--audio-seconds', type=float, default=5)
    audio.add_argument('--video-only', action='store_true', help='Verify the video segment without a separate audio sample')
    parser.add_argument('--segment-start', type=float, default=0)
    parser.add_argument('--segment-seconds', type=float, default=1)
    parser.add_argument('--history-file', type=Path)
    args = parser.parse_args(argv)
    os.umask(0o077)
    history_path = args.history_file or source_limits().root.parent/'source-verifier-history.json'
    history = []
    if history_path.exists():
        if history_path.is_symlink() or history_path.stat().st_mode & 0o077 or history_path.stat().st_size > 16384:
            parser.error('Private verifier history is invalid')
        history = json.loads(history_path.read_text())
        if not isinstance(history, list) or any(not isinstance(value, str) or not re.fullmatch('[0-9a-f]{64}', value) for value in history):
            parser.error('Private verifier history is invalid')

    def remember(fingerprint):
        history.append(fingerprint)
        history_path.parent.mkdir(parents=True, exist_ok=True)
        history_path.write_text(json.dumps(history[-100:]))
        history_path.chmod(0o600)

    try:
        result = verify(args.url, audio_seconds=None if args.video_only else args.audio_seconds,
            segment_start=args.segment_start, segment_seconds=args.segment_seconds,
            excluded_egress=history, on_lease=remember)
    except ValueError as error:
        parser.error(str(error))
    args.report.write_text(json.dumps(result, indent=2)+'\n')
    print(json.dumps(result))
    return 0 if result['ok'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
