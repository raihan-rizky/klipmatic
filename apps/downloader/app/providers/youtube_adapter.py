from __future__ import annotations

from app.errors import JobError
from app.ytdlp import SourceMeta, parse_meta


def fetch_metadata(url: str, *, session) -> SourceMeta | None:
    """Use the metadata client owned by this attempt's MCP browser session."""
    try:
        body = session.metadata_fetch(url)
        parsed = parse_meta({**body, 'duration': body.get('duration_sec'), 'uploader': body.get('channel'),
                             'thumbnail': body.get('thumbnail_url')}, default_availability='unknown')
        return SourceMeta(title=parsed.title, channel=parsed.channel, duration_sec=parsed.duration_sec,
                          thumbnail_url=parsed.thumbnail_url, availability=parsed.availability, provider='youtubei.js')
    except JobError as error:
        if not error.blocks_source_fallback and error.reason in {'EXTRACTOR', 'SOURCE_HTTP'}:
            return None
        raise
    except (ValueError, TypeError):
        return None
