from contextlib import contextmanager
from dataclasses import replace
from pathlib import Path
from unittest.mock import MagicMock

import pytest
from app.errors import JobError
from app.handlers.ingest import handle_ingest
from app.handlers.render_previews import handle_render_previews
from app.providers.transcription import TranscriptResult, Word
from app.queue import Job
from app.ytdlp import SourceMeta

from tests.pipeline_fakes import MemoryStorage, SessionFactory, batch_options, claimed_job

META = SourceMeta(
    title="Podcast Contoh",
    channel="Channel Contoh",
    duration_sec=3600,
    thumbnail_url="https://example.com/t.jpg",
    availability="public",
)

CAPTION = TranscriptResult(
    language="id",
    text="caption youtube yang sudah tersedia",
    words=[Word('caption', float(i*90), float((i+1)*90)) for i in range(40)],
    provider="youtube_caption",
    model="whisper-large-v3-turbo",
    cost_usd=0.0,
    timing_precision="estimated",
)


def _user(conn, email: str) -> str:
    uid = conn.execute(
        "insert into auth.users (email) values (%s) returning id", (email,)
    ).fetchone()[0]
    conn.execute("insert into profiles (user_id) values (%s)", (uid,))
    conn.commit()
    return str(uid)


def _source(conn, owner: str, external_id: str = "dQw4w9WgXcQ") -> str:
    sid = conn.execute(
        """
        insert into sources (kind, external_id, is_public, owner_user_id, url_original, status)
        values ('youtube', %s, false, %s, 'https://youtu.be/x', 'pending')
        returning id
        """,
        (external_id, owner),
    ).fetchone()[0]
    conn.commit()
    return str(sid)


def _project(conn, user: str, source: str) -> str:
    pid = conn.execute(
        "insert into projects (user_id, source_id, title) values (%s, %s, 'p') returning id",
        (user, source),
    ).fetchone()[0]
    conn.commit()
    return str(pid)


def _job(conn, source_id: str, project_id: str, user_id: str) -> Job:
    """Membuat baris job sungguhan.

    Handler memanggil heartbeat() yang menulis ke jobs.id bertipe uuid, jadi
    id rekaan seperti "j1" ditolak database.
    """
    payload = {"source_id": source_id, "project_id": project_id}
    return claimed_job(conn, 'ingest', payload, user_id=user_id, project_id=project_id)


@pytest.fixture
def deps(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("YOUTUBE_CAPTION_FIRST", "true")
    storage = MagicMock(wraps=MemoryStorage())

    def fake_download(url, dest, on_progress, *, session, media):
        assert session.source_closed and media is not None
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(b"audio palsu")
        on_progress(50)
        return dest

    def fake_extract(src, dest, *, session):
        assert session.source_closed
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(b"opus palsu")
        return dest

    return {
        "storage": storage,
        "probe": lambda url, **kwargs: META,
        "download_audio": fake_download,
        "extract_audio": fake_extract,
        "caption_fn": lambda url, duration, workdir, **kwargs: None,
        "transcript_fallback_fn": lambda *args, **kwargs: None,
        "session_factory": SessionFactory(tmp_path),
        "resolve_media": lambda *args, **kwargs: object(),
        "workdir": tmp_path,
    }


def test_tiktok_share_is_resolved_once_for_audio_and_later_previews(conn, deps, tmp_path):
    owner = _user(conn, 'share@test.id')
    source = _source(conn, owner, 'short:vt.tiktok.com/ABCdef')
    short = 'https://vt.tiktok.com/ABCdef/'
    video = 'https://www.tiktok.com/@creator/video/7123456789012345678'
    conn.execute("update sources set kind='tiktok',url_original=%s where id=%s", (short, source))
    project = _project(conn, owner, source)
    factory = deps['session_factory']

    @contextmanager
    def session_factory(conn, job, url):
        assert url == short
        with factory(conn, job, url) as session:
            session.resolved_url = video
            yield session

    deps['session_factory'] = session_factory
    deps['probe'] = MagicMock(return_value=META)
    deps['resolve_media'] = MagicMock(return_value=object())
    deps['caption_fn'] = lambda *args, **kwargs: pytest.fail('TikTok should use audio')
    handle_ingest(conn, _job(conn, source, project, owner), **deps)
    assert deps['probe'].call_args.args == (video,)
    assert deps['resolve_media'].call_args.args == (video,)
    assert conn.execute('select status,url_original,is_public from sources where id=%s', (source,)).fetchone() == (
        'ready', video, False)

    candidate = conn.execute('''insert into clip_candidates
        (project_id, start_sec, end_sec, score, title, hook_text, transcript_slice)
        values (%s, 0, 15, 1, 'Clip', 'Hook', 'Words') returning id''', (project,)).fetchone()[0]
    payload = {'project_id': project, 'source_id': source, 'candidate_id': str(candidate)}
    preview = claimed_job(conn, 'render_candidate_preview', payload, user_id=owner, project_id=project)
    options = batch_options(tmp_path)
    options['resolve_media'] = MagicMock(return_value=object())

    def download(url, start, end, dest, **kwargs):
        assert url == video
        dest.write_bytes(b'clip')

    handle_render_previews(conn, preview, storage=deps['storage'], download=download,
        extract_frames=lambda *args, **kwargs: [], compute_focus=lambda frames: .5,
        crop=lambda src, dest, focus, **kwargs: dest.write_bytes(src.read_bytes()), **options)
    assert options['resolve_media'].call_args.args == (video,)
    assert conn.execute('select preview_status from clip_candidates where id=%s', (candidate,)).fetchone() == ('ready',)


def test_ingest_baru_mengunggah_audio_dan_menandai_ready(conn, deps):
    u = _user(conn, "a@test.id")
    s = _source(conn, u)
    p = _project(conn, u, s)

    handle_ingest(
        conn, _job(conn, s, p, u), **deps
    )

    row = conn.execute(
        "select status, audio_r2_key, audio_sha256, duration_sec, title, is_public "
        "from sources where id = %s",
        (s,),
    ).fetchone()
    assert row[0] == "ready"
    assert row[1].startswith("audio/")
    assert len(row[2]) == 64
    assert row[3] == 3600
    assert row[4] == "Podcast Contoh"
    assert row[5] is True  # dipromosikan karena availability == 'public'
    deps["storage"].put_file.assert_called_once()


def test_caption_youtube_layak_melewati_download_audio_dan_provider(conn, deps):
    u = _user(conn, "caption@test.id")
    s = _source(conn, u, "caption-video")
    p = _project(conn, u, s)
    deps["caption_fn"] = lambda url, duration, workdir, **kwargs: CAPTION
    deps["download_audio"] = lambda *args, **kwargs: pytest.fail("audio tidak boleh diunduh")
    deps["extract_audio"] = lambda *args: pytest.fail("ffmpeg tidak boleh dipanggil")

    handle_ingest(conn, _job(conn, s, p, u), **deps)

    source = conn.execute(
        "select status, audio_r2_key, audio_sha256 from sources where id = %s", (s,)
    ).fetchone()
    transcript = conn.execute(
        "select provider, word_count, cost_usd from transcripts where source_id = %s", (s,)
    ).fetchone()
    assert source == ("ready", None, None)
    assert transcript[0] == "youtube_caption"
    assert transcript[1] == 40
    assert float(transcript[2]) == 0.0
    deps["storage"].put_file.assert_not_called()
    deps["storage"].put_bytes.assert_called_once()

    body = deps["storage"].put_bytes.call_args.args[1].decode("utf-8")
    assert '"timing_precision": "estimated"' in body


def test_probe_blocked_without_metadata_does_not_claim_transcript_success(conn, deps):
    u = _user(conn, "blocked-fallback@test.id")
    s = _source(conn, u, "blocked-fallback-video")
    p = _project(conn, u, s)

    def blocked_probe(url, **kwargs):
        raise JobError("SOURCE_BLOCKED", "blocked", terminal=False)

    deps["probe"] = blocked_probe
    deps["transcript_fallback_fn"] = lambda *args, **kwargs: pytest.fail('valid metadata is required')

    with pytest.raises(JobError, match='blocked'):
        handle_ingest(conn, _job(conn, s, p, u), **deps)

    source = conn.execute(
        "select status, audio_r2_key, error_code from sources where id = %s", (s,)
    ).fetchone()
    transcript = conn.execute(
        "select provider, cost_usd from transcripts where source_id = %s", (s,)
    ).fetchone()
    assert source == ("failed", None, 'SOURCE_BLOCKED')
    assert transcript is None


def test_sumber_unlisted_tetap_privat(conn, deps):
    u = _user(conn, "b@test.id")
    s = _source(conn, u)
    p = _project(conn, u, s)
    deps["probe"] = lambda url, **kwargs: replace(META, availability="unlisted")

    handle_ingest(
        conn, _job(conn, s, p, u), **deps
    )

    row = conn.execute(
        "select is_public, owner_user_id from sources where id = %s", (s,)
    ).fetchone()
    assert row[0] is False
    assert str(row[1]) == u


def test_user_kedua_memakai_ulang_sumber_publik_tanpa_mengunduh(conn, deps):
    a = _user(conn, "a2@test.id")
    sa = _source(conn, a)
    pa = _project(conn, a, sa)
    handle_ingest(
        conn, _job(conn, sa, pa, a), **deps
    )

    b = _user(conn, "b2@test.id")
    sb = _source(conn, b)  # baris privat milik B untuk video yang sama
    pb = _project(conn, b, sb)

    called = []
    deps["probe"] = lambda url, **kwargs: called.append(url) or META

    handle_ingest(
        conn, _job(conn, sb, pb, b), **deps
    )

    assert called == []  # yt-dlp tidak dipanggil sama sekali
    # Proyek B dialihkan ke sumber publik milik bersama, baris duplikat dihapus.
    assert (
        str(conn.execute("select source_id from projects where id = %s", (pb,)).fetchone()[0])
        == sa
    )
    assert conn.execute("select count(*) from sources where id = %s", (sb,)).fetchone()[0] == 0


def test_sumber_privat_tidak_dipakai_ulang_lintas_user(conn, deps):
    unlisted = replace(META, availability="unlisted")
    deps["probe"] = lambda url, **kwargs: unlisted
    a = _user(conn, "a3@test.id")
    sa = _source(conn, a, "GDRIVE_ID_AAAAAAAAAAAAAAA")
    pa = _project(conn, a, sa)
    handle_ingest(
        conn, _job(conn, sa, pa, a), **deps
    )

    b = _user(conn, "b3@test.id")
    sb = _source(conn, b, "GDRIVE_ID_AAAAAAAAAAAAAAA")
    pb = _project(conn, b, sb)

    called = []
    deps["probe"] = lambda url, **kwargs: called.append(url) or unlisted
    handle_ingest(
        conn, _job(conn, sb, pb, b), **deps
    )

    assert len(called) == 1  # B mengunduh sendiri, tidak memakai milik A
    assert (
        str(conn.execute("select source_id from projects where id = %s", (pb,)).fetchone()[0])
        == sb
    )


def test_merantai_ke_transcribe_setelah_berhasil(conn, deps):
    u = _user(conn, "rantai@test.id")
    s = _source(conn, u)
    p = _project(conn, u, s)

    handle_ingest(conn, _job(conn, s, p, u), **deps)

    row = conn.execute(
        "select payload->>'source_id', payload->>'project_id', user_id "
        "from jobs where type = 'transcribe'"
    ).fetchone()
    assert row[0] == s
    assert row[1] == p
    assert str(row[2]) == u


def test_cache_hit_tetap_merantai_ke_transcribe(conn, deps):
    """Proyek user kedua harus tetap maju ke transkripsi meski audionya
    dipakai ulang, bukan berhenti diam-diam."""
    a = _user(conn, "rantai-a@test.id")
    sa = _source(conn, a)
    pa = _project(conn, a, sa)
    handle_ingest(conn, _job(conn, sa, pa, a), **deps)

    b = _user(conn, "rantai-b@test.id")
    sb = _source(conn, b)
    pb = _project(conn, b, sb)
    handle_ingest(conn, _job(conn, sb, pb, b), **deps)

    row = conn.execute(
        "select payload->>'source_id' from jobs "
        "where type = 'transcribe' and project_id = %s",
        (pb,),
    ).fetchone()
    assert row is not None
    assert row[0] == sa  # menunjuk sumber bersama, bukan baris yang dihapus


def test_kegagalan_tidak_merantai_ke_transcribe(conn, deps):
    u = _user(conn, "gagal@test.id")
    s = _source(conn, u)
    p = _project(conn, u, s)
    deps["probe"] = lambda url, **kwargs: (_ for _ in ()).throw(
        JobError("SOURCE_BLOCKED", "diblokir", terminal=False)
    )
    deps["transcript_fallback_fn"] = lambda *_args, **_kwargs: None

    with pytest.raises(JobError):
        handle_ingest(conn, _job(conn, s, p, u), **deps)

    assert conn.execute("select count(*) from jobs where type = 'transcribe'").fetchone()[0] == 0


def test_error_terminal_menandai_sumber_failed(conn, deps):
    u = _user(conn, "c@test.id")
    s = _source(conn, u)
    p = _project(conn, u, s)

    def boom(url, **kwargs):
        raise JobError("SOURCE_UNAVAILABLE", "privat", terminal=True)

    deps["probe"] = boom

    with pytest.raises(JobError) as e:
        handle_ingest(
            conn, _job(conn, s, p, u), **deps
        )

    assert e.value.code == "SOURCE_UNAVAILABLE"
    row = conn.execute(
        "select status, error_code from sources where id = %s", (s,)
    ).fetchone()
    assert row == ("failed", "SOURCE_UNAVAILABLE")
