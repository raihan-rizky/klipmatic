"""Render only missing candidate previews, preserving completed outputs on retry."""
from __future__ import annotations

import logging
import os
from functools import partial
from pathlib import Path

from app.candidate_batch import handle_candidate_batch, render_thumbnail
from app.face_focus import compute_focus_x as _default_compute_focus_x
from app.ffmpeg import crop_vertical as _default_crop_vertical
from app.ffmpeg import extract_thumbnail as _extract_thumbnail
from app.media_batch import MediaOutput, verify_local_media
from app.source_provider import direct_env
from app.source_session import job_source_session
from app.subprocesses import run_command
from app.ytdlp import download_section as _default_download_section
from app.ytdlp import resolve_media as _resolve_media

log = logging.getLogger(__name__)
FRAMES_PER_CANDIDATE_FPS = .5
MAX_FRAMES_PER_CANDIDATE = 16


def _extract_frames(src: Path, dest_dir: Path, fps: float = FRAMES_PER_CANDIDATE_FPS, *, session=None) -> list[Path]:
    dest_dir.mkdir(parents=True, exist_ok=True)
    proc = run_command(['ffmpeg', '-nostdin', '-y', '-hide_banner', '-loglevel', 'error', '-i', str(src),
        '-vf', f'fps={fps}', '-frames:v', str(MAX_FRAMES_PER_CANDIDATE), '-q:v', '5', str(dest_dir/'frame_%04d.jpg')],
        tool='ffmpeg', operation='extract_preview_frames', timeout_sec=300,
        session=session, env=direct_env(os.environ))
    if proc.returncode:
        log.warning('Preview face-frame extraction was unavailable.')
        return []
    return sorted(dest_dir.glob('frame_*.jpg'))


def render_candidate_preview(item, path, session, *, require_audio=False, extract_frames=_extract_frames,
                             compute_focus=_default_compute_focus_x, crop=_default_crop_vertical):
    frames = extract_frames(path, path.parent/'frames', FRAMES_PER_CANDIDATE_FPS, session=session)
    session.check_active()
    focus = compute_focus(frames)
    session.check_active()
    output = path.parent/'preview.mp4'
    crop(path, output, focus, session=session)
    return MediaOutput(output, 'preview_with_audio' if require_audio else 'preview', item.end-item.start)


def handle_render_previews(conn, job, *, storage=None, download=_default_download_section,
        extract_frames=_extract_frames, compute_focus=_default_compute_focus_x,
        crop=_default_crop_vertical, workdir=None, session_factory=job_source_session,
        resolve_media=_resolve_media, verify=verify_local_media, limits=None, extract_thumbnail=_extract_thumbnail):
    reuse_range = job.type == 'render_candidate_preview' and job.payload.get('reuse_candidate_range') is True
    processors = {}
    if reuse_range:
        processors['thumbnail'] = partial(render_thumbnail, extract=extract_thumbnail, full_range=True)
    processors['preview'] = partial(render_candidate_preview, require_audio=reuse_range,
                                    extract_frames=extract_frames, compute_focus=compute_focus, crop=crop)
    handle_candidate_batch(conn, job, storage=storage, workdir=workdir, limits=limits,
        session_factory=session_factory, resolve_media=resolve_media, download=download,
        verify=verify, processors=processors, select_range=lambda start, end: (start, end))
