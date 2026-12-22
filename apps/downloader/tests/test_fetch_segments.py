from __future__ import annotations

import json
import subprocess
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from unittest.mock import MagicMock

import pytest

from app import ytdlp
from app.errors import JobError, StaleAttempt
from app.handlers.fetch_segments import handle_fetch_segments
from app.providers.transcription import TranscriptResult, Word
from app.queue import Job
from app.segment_cache import SEGMENT_TTL_DAYS
from tests.pipeline_fakes import batch_options, claimed_job


def _source(conn) -> str:
    sid = conn.execute(
        """
        insert into sources (kind, external_id, is_public, url_original, status, duration_sec)
        values ('youtube', 'segmen0001', true, 'https://youtu.be/x', 'ready', 600)
        returning id"""
    ).fetchone()[0]
    conn.commit()
    return str(sid)


def _private_source(conn, owner_user_id: str) -> str:
    sid = conn.execute(
        """
        insert into sources
               (kind, external_id, is_public, owner_user_id, url_original, status, duration_sec)
        values ('youtube', 'privat0001', false, %s, 'https://youtu.be/priv', 'ready', 600)
        returning id""",
        (owner_user_id,),
    ).fetchone()[0]
    conn.commit()
    return str(sid)


def _user(conn, email: str) -> str:
    uid = conn.execute(
        "insert into auth.users (email) values (%s) returning id", (email,)
    ).fetchone()[0]
    conn.execute("insert into profiles (user_id) values (%s)", (uid,))
    conn.commit()
    return str(uid)


def _project(conn, sid: str) -> tuple[str, str]:
    uid = _user(conn, "s@test.id")
    pid = conn.execute(
        "insert into projects (user_id, source_id, title) values (%s, %s, 'p') returning id",
        (uid, sid),
    ).fetchone()[0]
    conn.commit()
    return str(pid), str(uid)


def _job(
    conn,
    sid: str,
    pid: str,
    uid: str,
    ranges: list[dict],
    *,
    clip_id: str | None = None,
) -> Job:
    """Membuat baris job sungguhan.

    Handler memanggil heartbeat() yang menulis ke jobs.id bertipe uuid, jadi
    id rekaan seperti "j1" ditolak database.
    """
    payload = {"source_id": sid, "project_id": pid, "ranges": ranges}
    if clip_id:
        payload["clip_id"] = clip_id
    return claimed_job(conn, "fetch_segments", payload, user_id=uid, project_id=pid)


def _clip_dengan_caption_estimasi(conn, sid: str, pid: str) -> str:
    candidate_id = conn.execute(
        """
        insert into clip_candidates
               (project_id, start_sec, end_sec, score, title, hook_text, transcript_slice)
        values (%s, 10, 80, 0.9, 'c', 'h', 'halo dunia')
        returning id
        """,
        (pid,),
    ).fetchone()[0]
    clip_id = conn.execute(
        """
        insert into clips (project_id, candidate_id, duration_sec)
        values (%s, %s, 70) returning id
        """,
        (pid, candidate_id),
    ).fetchone()[0]
    conn.execute(
        """
        insert into transcripts
               (source_id, provider, model, language, r2_key, word_count, cost_usd)
        values (%s, 'youtube_caption', 'caption-hybrid-v1', 'id',
                'transcripts/estimated.json', 2, 0)
        """,
        (sid,),
    )
    conn.commit()
    return str(clip_id)


def _segments(conn, sid: str) -> list[tuple]:
    return conn.execute(
        "select start_sec, end_sec, r2_key, expires_at, bytes from media_segments "
        "where source_id = %s order by start_sec",
        (sid,),
    ).fetchall()


@pytest.fixture
def deps(tmp_path):
    # Storage palsu yang mengingat apa yang sudah diunggah. Handler tidak lagi
    # menanyakan exists(), tetapi MagicMock polos akan menjawab truthy untuk
    # apa pun, sehingga regresi yang menghidupkan lagi pemeriksaan itu akan
    # dinilai terhadap jawaban palsu, bukan terhadap isi bucket.
    uploaded: set[str] = set()
    storage = MagicMock()
    storage.exists.side_effect = lambda key: key in uploaded
    storage.put_file.side_effect = lambda key, path, content_type: uploaded.add(key)
    storage.put_bytes.side_effect = lambda key, body, content_type: uploaded.add(key)
    calls = []

    def download(url, start, end, dest: Path, **kwargs):
        calls.append((start, end))
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(b"video palsu")
        return dest

    return {"storage": storage, "download": download, "workdir": tmp_path, "_calls": calls,
            **batch_options(tmp_path)}


def _clean(deps: dict) -> dict:
    return {k: v for k, v in deps.items() if not k.startswith("_")}


def test_mengunduh_setiap_rentang_dan_mencatatnya(conn, deps):
    sid = _source(conn)
    pid, uid = _project(conn, sid)
    ranges = [{"start_sec": 10, "end_sec": 80}, {"start_sec": 100, "end_sec": 170}]

    job = _job(conn, sid, pid, uid, ranges)
    handle_fetch_segments(conn, job, **_clean(deps))

    assert deps["_calls"] == [(10.0, 80.0), (100.0, 170.0)]
    rows = _segments(conn, sid)
    assert len(rows) == 2
    assert rows[0][2].startswith("segments/")
    assert rows[0][3] > datetime.now(timezone.utc) + timedelta(days=SEGMENT_TTL_DAYS - 1)
    assert rows[0][4] == len(b"video palsu")
    assert (
        conn.execute("select progress from jobs where id = %s", (job.id,)).fetchone()[0] == 100
    )


def test_rentang_yang_sudah_ada_tidak_diunduh_ulang(conn, deps):
    sid = _source(conn)
    pid, uid = _project(conn, sid)
    ranges = [{"start_sec": 10, "end_sec": 80}]

    handle_fetch_segments(conn, _job(conn, sid, pid, uid, ranges), **_clean(deps))
    handle_fetch_segments(conn, _job(conn, sid, pid, uid, ranges), **_clean(deps))

    assert deps["_calls"] == [(10.0, 80.0)]
    assert (
        conn.execute(
            "select count(*) from media_segments where source_id = %s", (sid,)
        ).fetchone()[0]
        == 1
    )


def test_cache_hit_tidak_menggeser_masa_berlaku_segmen(conn, deps):
    """expires_at adalah cermin jadwal hapus R2, jadi tidak boleh dimajukan.

    Lifecycle R2 menghapus objek tujuh hari setelah objek itu ditulis dan tidak
    pernah membaca kolom ini. Memperpanjangnya pada cache hit hanya membuat
    baris hidup lebih lama daripada objek yang ditunjuknya.
    """
    sid = _source(conn)
    pid, uid = _project(conn, sid)
    ranges = [{"start_sec": 10, "end_sec": 80}]

    handle_fetch_segments(conn, _job(conn, sid, pid, uid, ranges), **_clean(deps))
    # Segmen hampir kedaluwarsa: lifecycle R2 akan menghapus objeknya besok.
    conn.execute(
        "update media_segments set expires_at = now() + interval '1 day' where source_id = %s",
        (sid,),
    )
    conn.commit()
    sebelum = _segments(conn, sid)[0][3]

    handle_fetch_segments(conn, _job(conn, sid, pid, uid, ranges), **_clean(deps))

    assert _segments(conn, sid)[0][3] == sebelum
    assert deps["_calls"] == [(10.0, 80.0)]


def test_baris_kedaluwarsa_diambil_ulang_dan_kuncinya_disembuhkan(conn, deps):
    """Objek yang sudah dihapus lifecycle tidak boleh dianggap cache hit."""
    sid = _source(conn)
    pid, uid = _project(conn, sid)
    ranges = [{"start_sec": 10, "end_sec": 80}]

    handle_fetch_segments(conn, _job(conn, sid, pid, uid, ranges), **_clean(deps))
    kunci_asli = _segments(conn, sid)[0][2]
    # Tiga hari lalu R2 menghapus objeknya; kunci pada baris ini sudah mati.
    conn.execute(
        "update media_segments set expires_at = now() - interval '3 days', "
        "r2_key = 'segments/sudah-dihapus.mp4' where source_id = %s",
        (sid,),
    )
    conn.commit()

    handle_fetch_segments(conn, _job(conn, sid, pid, uid, ranges), **_clean(deps))

    assert deps["_calls"] == [(10.0, 80.0), (10.0, 80.0)]
    assert deps["storage"].put_file.call_count == 2
    rows = _segments(conn, sid)
    assert len(rows) == 1
    assert rows[0][2] == kunci_asli
    assert rows[0][3] > datetime.now(timezone.utc) + timedelta(days=SEGMENT_TTL_DAYS - 1)


def test_segmen_yang_berbagi_objek_mewarisi_masa_berlakunya(conn, deps):
    """Objek dipakai ulang, jadi baris baru tidak boleh mengklaim umur baru.

    Kalau baris kedua diberi tujuh hari penuh sementara objeknya sudah berumur
    lima hari, DB menunjuk kunci yang R2 hapus lima hari lebih awal.
    """
    sid = _source(conn)
    pid, uid = _project(conn, sid)

    handle_fetch_segments(
        conn, _job(conn, sid, pid, uid, [{"start_sec": 10, "end_sec": 80}]), **_clean(deps)
    )
    # Objeknya sudah berumur lima hari: R2 menghapusnya dua hari lagi.
    conn.execute(
        "update media_segments set expires_at = now() + interval '2 days' where source_id = %s",
        (sid,),
    )
    conn.commit()

    handle_fetch_segments(
        conn, _job(conn, sid, pid, uid, [{"start_sec": 100, "end_sec": 170}]), **_clean(deps)
    )

    rows = _segments(conn, sid)
    assert len(rows) == 2
    # Isi kedua unduhan palsu identik, jadi keduanya menunjuk objek yang sama.
    assert rows[0][2] == rows[1][2]
    assert deps["storage"].put_file.call_count == 1
    assert rows[1][3] == rows[0][3]
    assert rows[1][3] < datetime.now(timezone.utc) + timedelta(days=3)


def test_kunci_r2_ditentukan_oleh_isi_berkas(conn, deps):
    sid = _source(conn)
    pid, uid = _project(conn, sid)
    ranges = [{"start_sec": 10, "end_sec": 80}, {"start_sec": 100, "end_sec": 170}]

    handle_fetch_segments(conn, _job(conn, sid, pid, uid, ranges), **_clean(deps))

    keys = [r[2] for r in _segments(conn, sid)]
    # Kedua unduhan palsu menghasilkan byte identik, jadi keduanya menunjuk
    # objek yang sama: kunci berasal dari digest isi, bukan dari rentang.
    assert len(set(keys)) == 1
    assert deps["storage"].put_file.call_count == 1


def test_rentang_yang_beda_pecahan_detik_tidak_berbagi_berkas_sementara(conn, deps):
    """Dua rentang berbeda harus turun ke dua path berbeda.

    Nama berkas yang dibulatkan ke detik bulat membuat 10.2-80.4 dan 10.4-80.2
    menempati path yang sama; yt-dlp tidak menimpa berkas yang sudah ada,
    sehingga rentang kedua diam-diam merekam video rentang pertama.
    """
    sid = _source(conn)
    pid, uid = _project(conn, sid)
    tujuan: list[Path] = []

    def unduh_tanpa_menimpa(url, start, end, dest: Path, **kwargs):
        # Perilaku bawaan yt-dlp: berkas yang sudah ada dibiarkan apa adanya.
        tujuan.append(dest)
        if not dest.exists():
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(f"video {start}-{end}".encode())
        return dest

    deps["download"] = unduh_tanpa_menimpa
    ranges = [{"start_sec": 10.2, "end_sec": 80.4}, {"start_sec": 10.4, "end_sec": 80.2}]
    handle_fetch_segments(conn, _job(conn, sid, pid, uid, ranges), **_clean(deps))

    assert len(set(tujuan)) == 2
    rows = _segments(conn, sid)
    assert [(r[0], r[1]) for r in rows] == [
        (Decimal("10.200"), Decimal("80.400")),
        (Decimal("10.400"), Decimal("80.200")),
    ]
    # Isi kedua rentang berbeda, jadi kuncinya wajib berbeda pula.
    assert rows[0][2] != rows[1][2]


def test_rentang_dengan_pecahan_di_luar_skala_kolom_tetap_kena_cache(conn, deps):
    """Nilai dibulatkan di Python supaya sama persis dengan yang disimpan.

    Kolomnya numeric(10,3); kalau pembulatan diserahkan ke Postgres, pencarian
    memakai 10.0005 tidak pernah cocok dengan baris 10.001 yang baru ditulis.
    """
    sid = _source(conn)
    pid, uid = _project(conn, sid)
    ranges = [{"start_sec": 10.0005, "end_sec": 80.0}]

    handle_fetch_segments(conn, _job(conn, sid, pid, uid, ranges), **_clean(deps))
    handle_fetch_segments(conn, _job(conn, sid, pid, uid, ranges), **_clean(deps))

    assert len(deps["_calls"]) == 1
    rows = _segments(conn, sid)
    assert len(rows) == 1
    assert rows[0][0] == Decimal("10.001")


def test_berkas_sementara_dihapus_setelah_diunggah(conn, deps):
    """Segmen adalah artefak terbesar pipeline; disk VPS tidak boleh diisi."""
    sid = _source(conn)
    pid, uid = _project(conn, sid)
    ranges = [{"start_sec": 10, "end_sec": 80}, {"start_sec": 100, "end_sec": 170}]

    handle_fetch_segments(conn, _job(conn, sid, pid, uid, ranges), **_clean(deps))

    assert list(deps["workdir"].iterdir()) == []


def test_rentang_di_luar_durasi_ditolak(conn, deps):
    sid = _source(conn)
    pid, uid = _project(conn, sid)

    with pytest.raises(JobError) as e:
        handle_fetch_segments(
            conn,
            _job(conn, sid, pid, uid, [{"start_sec": 500, "end_sec": 900}]),
            **_clean(deps),
        )
    assert e.value.terminal is True
    assert deps["_calls"] == []


def test_rentang_terbalik_ditolak(conn, deps):
    sid = _source(conn)
    pid, uid = _project(conn, sid)

    with pytest.raises(JobError) as e:
        handle_fetch_segments(
            conn,
            _job(conn, sid, pid, uid, [{"start_sec": 80, "end_sec": 10}]),
            **_clean(deps),
        )
    assert e.value.terminal is True
    assert deps["_calls"] == []


def test_start_negatif_ditolak(conn, deps):
    """Tanpa penjagaan ini yt-dlp menerima `--download-sections *-5.000-80.000`."""
    sid = _source(conn)
    pid, uid = _project(conn, sid)

    with pytest.raises(JobError) as e:
        handle_fetch_segments(
            conn,
            _job(conn, sid, pid, uid, [{"start_sec": -5, "end_sec": 80}]),
            **_clean(deps),
        )
    assert e.value.terminal is True
    assert deps["_calls"] == []


def test_satu_rentang_tidak_valid_membatalkan_seluruh_job(conn, deps):
    sid = _source(conn)
    pid, uid = _project(conn, sid)
    ranges = [{"start_sec": 10, "end_sec": 80}, {"start_sec": 500, "end_sec": 900}]

    with pytest.raises(JobError):
        handle_fetch_segments(conn, _job(conn, sid, pid, uid, ranges), **_clean(deps))

    # Validasi berjalan sebelum unduhan pertama, jadi tidak ada bandwidth terbuang.
    assert deps["_calls"] == []
    assert (
        conn.execute(
            "select count(*) from media_segments where source_id = %s", (sid,)
        ).fetchone()[0]
        == 0
    )


def test_daftar_rentang_kosong_ditolak(conn, deps):
    sid = _source(conn)
    pid, uid = _project(conn, sid)

    with pytest.raises(JobError) as e:
        handle_fetch_segments(conn, _job(conn, sid, pid, uid, []), **_clean(deps))
    assert e.value.terminal is True


def test_source_tidak_dikenal_gagal_terminal(conn, deps):
    sid = _source(conn)
    pid, uid = _project(conn, sid)
    hilang = "00000000-0000-0000-0000-0000000000ff"

    with pytest.raises(JobError) as e:
        handle_fetch_segments(
            conn,
            _job(conn, hilang, pid, uid, [{"start_sec": 0, "end_sec": 10}]),
            **_clean(deps),
        )
    assert e.value.terminal is True
    assert deps["_calls"] == []


def test_source_privat_milik_user_lain_tidak_diunduh(conn, deps):
    """Worker memakai kredensial penuh, jadi RLS tidak menjaganya di sini."""
    sid = _source(conn)
    pid, uid = _project(conn, sid)
    milik_orang_lain = _private_source(conn, _user(conn, "lain@test.id"))

    with pytest.raises(JobError) as e:
        handle_fetch_segments(
            conn,
            _job(conn, milik_orang_lain, pid, uid, [{"start_sec": 0, "end_sec": 10}]),
            **_clean(deps),
        )
    assert e.value.terminal is True
    assert deps["_calls"] == []
    assert (
        conn.execute(
            "select count(*) from media_segments where source_id = %s", (milik_orang_lain,)
        ).fetchone()[0]
        == 0
    )


def test_source_privat_milik_sendiri_tetap_diunduh(conn, deps):
    """Penjagaan kepemilikan tidak boleh mengunci pemiliknya sendiri."""
    sid = _source(conn)
    pid, uid = _project(conn, sid)
    milik_sendiri = _private_source(conn, uid)
    conn.execute('update projects set source_id=%s where id=%s', (milik_sendiri, pid))
    conn.commit()

    handle_fetch_segments(
        conn,
        _job(conn, milik_sendiri, pid, uid, [{"start_sec": 0, "end_sec": 10}]),
        **_clean(deps),
    )

    assert deps["_calls"] == [(0.0, 10.0)]
    assert len(_segments(conn, milik_sendiri)) == 1


def test_caption_estimasi_dipresisikan_hanya_untuk_segmen_terpilih(conn, deps):
    sid = _source(conn)
    pid, uid = _project(conn, sid)
    clip_id = _clip_dengan_caption_estimasi(conn, sid, pid)
    deps["storage"].get_bytes.return_value = json.dumps(
        {
            "timing_precision": "estimated",
            "words": [
                {"text": "halo", "start": 10, "end": 11},
                {"text": "dunia", "start": 11, "end": 12},
            ],
        }
    ).encode()
    result = TranscriptResult(
        language="id",
        text="halo dunia",
        words=[Word("halo", 0.2, 0.6), Word("dunia", 0.6, 1.0)],
        provider="deepinfra",
        model="whisper-large-v3-turbo",
        cost_usd=0.001,
    )
    transcribe = MagicMock(return_value=result)

    def extract_audio(segment: Path, audio: Path, **kwargs) -> Path:
        assert segment.read_bytes() == b"video palsu"
        audio.write_bytes(b"audio")
        return audio

    handle_fetch_segments(
        conn,
        _job(
            conn,
            sid,
            pid,
            uid,
            [{"start_sec": 10, "end_sec": 80}],
            clip_id=clip_id,
        ),
        **_clean(deps),
        transcribe=transcribe,
        extract_audio=extract_audio,
    )

    assert transcribe.call_args.args[1] == 70
    key, body, content_type = deps["storage"].put_bytes.call_args.args
    import hashlib
    assert key == f"clip-transcripts/{clip_id}/{hashlib.sha256(body).hexdigest()}.json"
    assert conn.execute('select precision_transcript_key from clips where id=%s', (clip_id,)).fetchone() == (key,)
    assert content_type == "application/json"
    saved = json.loads(body)
    assert saved["timing_precision"] == "word"
    assert saved["words"][0] == {"text": "halo", "start": 0.2, "end": 0.6}
    assert len(_segments(conn, sid)) == 1


def test_provider_precision_gagal_tetap_mempublikasikan_segmen_estimasi(conn, deps):
    sid = _source(conn)
    pid, uid = _project(conn, sid)
    clip_id = _clip_dengan_caption_estimasi(conn, sid, pid)
    deps["storage"].get_bytes.return_value = b'{"timing_precision":"estimated"}'

    handle_fetch_segments(
        conn,
        _job(
            conn,
            sid,
            pid,
            uid,
            [{"start_sec": 10, "end_sec": 80}],
            clip_id=clip_id,
        ),
        **_clean(deps),
        transcribe=MagicMock(
            side_effect=JobError("TRANSCRIBE_FAILED", "provider down", terminal=False)
        ),
        extract_audio=lambda _segment, audio, **kwargs: audio.write_bytes(b"audio") or audio,
    )

    assert len(_segments(conn, sid)) == 1
    deps["storage"].put_bytes.assert_not_called()


@pytest.mark.parametrize('value', [float('nan'), float('inf'), -float('inf'), None, 'bad'])
def test_nonfinite_ranges_do_not_allocate_session(conn, deps, value):
    sid = _source(conn)
    pid, uid = _project(conn, sid)
    # JSON cannot carry nonfinite numbers; test the untrusted handler boundary.
    from dataclasses import replace
    job = _job(conn, sid, pid, uid, [{'start_sec': 0, 'end_sec': 2}])
    job = replace(job, payload={**job.payload, 'ranges': [{'start_sec': value, 'end_sec': 2}]})
    with pytest.raises(JobError) as error:
        handle_fetch_segments(conn, job, **_clean(deps))
    assert error.value.terminal
    assert not deps['session_factory'].sessions


def test_precision_upload_from_stale_worker_cannot_replace_pointer(conn, deps):
    sid = _source(conn)
    pid, uid = _project(conn, sid)
    clip_id = _clip_dengan_caption_estimasi(conn, sid, pid)
    job = _job(conn, sid, pid, uid, [{'start_sec': 10, 'end_sec': 80}], clip_id=clip_id)
    deps['storage'].get_bytes.return_value = b'{"timing_precision":"estimated"}'
    result = TranscriptResult(language='id', text='hello', words=[Word('hello', 0, 1)],
        provider='deepinfra', model='whisper', cost_usd=0)

    def reclaim(key, body, content_type):
        conn.execute("update jobs set attempts=2,locked_by='replacement' where id=%s", (job.id,))
        conn.commit()

    deps['storage'].put_bytes.side_effect = reclaim
    with pytest.raises(StaleAttempt):
        handle_fetch_segments(conn, job, **_clean(deps), transcribe=lambda *args: result,
            extract_audio=lambda src, dest, **kwargs: dest.write_bytes(b'audio'))
    conn.rollback()
    assert conn.execute('select precision_transcript_key from clips where id=%s', (clip_id,)).fetchone() == (None,)
    assert [(row[0], row[1]) for row in _segments(conn, sid)] == [(Decimal(10), Decimal(80))]


def test_clip_range_mismatch_rejected_before_source_or_precision_work(conn, deps):
    sid = _source(conn)
    pid, uid = _project(conn, sid)
    clip_id = _clip_dengan_caption_estimasi(conn, sid, pid)
    job = _job(conn, sid, pid, uid, [{'start_sec': 0, 'end_sec': 3}], clip_id=clip_id)
    with pytest.raises(JobError) as error:
        handle_fetch_segments(conn, job, **_clean(deps))
    assert error.value.terminal
    assert not deps['session_factory'].sessions


def test_download_section_meminta_rentang_dan_codec_yang_didekode_browser(media_origin):
    state, session = media_origin, media_origin.session
    dest = session.staging_dir / 'seg.mp4'
    assert ytdlp.download_section(state.url, .25, 1.5, dest, session=session) == dest
    probe = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'stream=codec_name:format=duration',
                            '-of', 'json', str(dest)], capture_output=True, text=True, check=True, timeout=10)
    data = json.loads(probe.stdout)
    assert {stream['codec_name'] for stream in data['streams']} == {'h264', 'aac'}
    assert 1.1 < float(data['format']['duration']) < 1.5
    assert state.proxy_closed


def test_download_section_menerjemahkan_error_yt_dlp(media_origin):
    media_origin.metadata_status = 404
    with pytest.raises(JobError) as e:
        ytdlp.download_section(media_origin.url, 0, 1, media_origin.session.staging_dir/'seg.mp4', session=media_origin.session)
    assert e.value.code == "SOURCE_UNAVAILABLE"
    assert e.value.terminal is True


def test_download_section_gagal_bila_berkas_tidak_terbentuk(media_origin):
    media_origin.empty_media = True
    dest = media_origin.session.staging_dir/'seg.mp4'
    with pytest.raises(JobError) as e:
        ytdlp.download_section(media_origin.url, 0, 1, dest, session=media_origin.session)
    assert e.value.code == "INTERNAL"
    assert not dest.exists()
