from __future__ import annotations

from functools import partial

from app.candidate_batch import handle_candidate_batch
from app.ffmpeg import extract_thumbnail as _extract_thumbnail
from app.handlers import render_previews
from app.media_batch import MediaOutput, verify_local_media
from app.source_session import job_source_session
from app.ytdlp import download_section as _download_section
from app.ytdlp import resolve_media as _resolve_media


def thumbnail_time(start: float, end: float) -> float:
    return start+min(2.0, (end-start)*.20)


def handle_prepare_thumbnails(conn, job, *, storage=None, download=_download_section,
                              extract=_extract_thumbnail, workdir=None, session_factory=job_source_session,
                              resolve_media=_resolve_media, verify=verify_local_media, limits=None):
    reuse_range = job.payload.get('reuse_candidate_range') is True

    def select_range(start, end):
        if reuse_range:
            return start, end
        capture = thumbnail_time(start, end)
        return capture, min(capture+1, end)

    def process(item, path, session):
        output = path.parent/'thumbnail.webp'
        if reuse_range:
            extract(path, output, at_sec=thumbnail_time(item.start, item.end)-item.start, session=session)
        else:
            extract(path, output, session=session)
        return MediaOutput(output, 'image')

    preview_process = partial(render_previews.render_candidate_preview, require_audio=True) if reuse_range else None
    handle_candidate_batch(conn, job, kind='thumbnail', storage=storage, workdir=workdir, limits=limits,
        session_factory=session_factory, resolve_media=resolve_media, download=download,
        verify=verify, process=process, select_range=select_range, preview_process=preview_process)
