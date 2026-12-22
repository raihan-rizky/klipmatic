from __future__ import annotations

from functools import partial

from app.candidate_batch import handle_candidate_batch, render_thumbnail, thumbnail_time
from app.ffmpeg import extract_thumbnail as _extract_thumbnail
from app.handlers import render_previews
from app.media_batch import verify_local_media
from app.source_session import job_source_session
from app.ytdlp import download_section as _download_section
from app.ytdlp import resolve_media as _resolve_media


def handle_prepare_thumbnails(conn, job, *, storage=None, download=_download_section,
                              extract=_extract_thumbnail, workdir=None, session_factory=job_source_session,
                              resolve_media=_resolve_media, verify=verify_local_media, limits=None):
    reuse_range = job.payload.get('reuse_candidate_range') is True and job.payload.get('preview_strategy') != 'on_demand'

    def select_range(start, end):
        if reuse_range:
            return start, end
        capture = thumbnail_time(start, end)
        return capture, min(capture+1, end)

    processors = {'thumbnail': partial(render_thumbnail, extract=extract, full_range=reuse_range)}
    if reuse_range:
        processors['preview'] = partial(render_previews.render_candidate_preview, require_audio=True)
    handle_candidate_batch(conn, job, storage=storage, workdir=workdir, limits=limits,
        session_factory=session_factory, resolve_media=resolve_media, download=download,
        verify=verify, processors=processors, select_range=select_range)
