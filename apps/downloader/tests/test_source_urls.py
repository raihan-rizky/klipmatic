from app.source_urls import source_access_url


def test_youtube_links_open_on_the_canonical_host():
    for raw in (
        'youtu.be/srREmJr8BwI?t=8',
        ' https://m.youtube.com/shorts/srREmJr8BwI ',
        'https://music.youtube.com/watch?v=srREmJr8BwI&list=example',
        'https://youtube.com/v/srREmJr8BwI',
        'https://www.youtube.com/live/srREmJr8BwI',
        'https://youtube.com/embed/srREmJr8BwI',
    ):
        assert source_access_url(raw) == 'https://www.youtube.com/watch?v=srREmJr8BwI'


def test_scheme_optional_sources_preserve_required_query_parameters():
    assert source_access_url('tiktok.com/@example/video/123456') == 'https://www.tiktok.com/@example/video/123456'
    drive = 'drive.google.com/open?id=abcdefghijklmnopqrst&resourcekey=fixture'
    assert source_access_url(drive) == 'https://'+drive
    assert source_access_url('http://127.0.0.1:8765/fixture') == 'http://127.0.0.1:8765/fixture'
