"""Use a stable source host for the browser, extractor and caption providers."""
import re
from urllib.parse import parse_qs, urlsplit


def extract_video_id(url: str) -> str:
    parsed = urlsplit(url)
    host = (parsed.hostname or '').removeprefix('www.').removeprefix('m.')
    segments = [part for part in parsed.path.split('/') if part]
    candidate = ''
    if host == 'youtu.be' and segments:
        candidate = segments[0]
    elif host in {'youtube.com', 'music.youtube.com'}:
        candidate = parse_qs(parsed.query).get('v', [''])[0]
        if not candidate and len(segments) >= 2 and segments[0] in {'shorts', 'embed', 'live', 'v'}:
            candidate = segments[1]
    if not re.fullmatch(r'[A-Za-z0-9_-]{11}', candidate):
        raise ValueError('URL tidak berisi video ID YouTube yang valid')
    return candidate


def source_access_url(raw: str) -> str:
    # Existing projects store the user's input verbatim, including links
    # without a scheme and aliases that redirect to a different hostname.
    url = raw.strip()
    if not url.lower().startswith(('https://', 'http://')):
        url = 'https://' + url
    parsed = urlsplit(url)
    if parsed.username or parsed.password:
        return url  # SessionRequest rejects credentials before opening a browser.
    if parsed.hostname in {'tiktok.com', 'www.tiktok.com', 'm.tiktok.com'}:
        video = re.fullmatch(r'/(?:(@[\w.-]+)/video|share/video|video|v|embed(?:/v2)?|player/v1)/(\d{6,25})(?:\.html)?/?',
                             parsed.path, re.ASCII)
        if video:
            return f'https://www.tiktok.com/{video[1] or "share"}/video/{video[2]}'
        return parsed._replace(scheme='https', netloc='www.tiktok.com').geturl()
    try:
        video_id = extract_video_id(url)
    except ValueError:
        return url
    return f'https://www.youtube.com/watch?v={video_id}'
