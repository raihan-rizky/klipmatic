import json
import logging
import wave
import weakref
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import ClassVar

import httpx
import pytest

from app.errors import JobError
from app.providers.transcription import (
    ProviderConfig,
    TranscriptResult,
    Word,
    cache_model,
    estimate_cost,
    load_providers,
    parse_response,
    transcribe,
)

FIXTURES = Path(__file__).parent / "fixtures"


def _fixture(name: str) -> dict:
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


def _client(handler) -> httpx.Client:
    return httpx.Client(transport=httpx.MockTransport(handler))


@pytest.fixture
def env(monkeypatch):
    monkeypatch.setenv("TRANSCRIBE_PROVIDERS", "deepinfra,groq")
    monkeypatch.setenv("TRANSCRIBE_DEEPINFRA_URL", "https://deepinfra.test/v1/audio")
    monkeypatch.setenv("TRANSCRIBE_DEEPINFRA_KEY", "RAHASIA-DEEPINFRA-123")
    monkeypatch.setenv("TRANSCRIBE_DEEPINFRA_MODEL", "openai/whisper-large-v3-turbo")
    monkeypatch.setenv("TRANSCRIBE_DEEPINFRA_USD_PER_MIN", "0.0002")
    monkeypatch.setenv("TRANSCRIBE_GROQ_URL", "https://groq.test/v1/audio")
    monkeypatch.setenv("TRANSCRIBE_GROQ_KEY", "RAHASIA-GROQ-456")
    monkeypatch.setenv("TRANSCRIBE_GROQ_MODEL", "whisper-large-v3-turbo")
    monkeypatch.setenv("TRANSCRIBE_GROQ_USD_PER_MIN", "0.0006")
    monkeypatch.setenv("TRANSCRIBE_CACHE_MODEL", "whisper-large-v3-turbo")


# --- konfigurasi ---------------------------------------------------------


def test_load_providers_membaca_urutan_dari_env(env):
    got = load_providers()
    assert [p.name for p in got] == ["deepinfra", "groq"]
    assert got[0].url == "https://deepinfra.test/v1/audio"
    assert got[0].model == "openai/whisper-large-v3-turbo"
    assert got[0].usd_per_min == 0.0002


def test_urutan_provider_dapat_dibalik_tanpa_ubah_kode(env, monkeypatch):
    monkeypatch.setenv("TRANSCRIBE_PROVIDERS", "groq,deepinfra")
    assert [p.name for p in load_providers()] == ["groq", "deepinfra"]


def test_provider_dengan_konfigurasi_tidak_lengkap_dilewati(env, monkeypatch):
    monkeypatch.setenv("TRANSCRIBE_PROVIDERS", "deepinfra,belumdiisi")
    assert [p.name for p in load_providers()] == ["deepinfra"]


def test_tanpa_provider_sama_sekali_gagal_dengan_pesan_jelas(monkeypatch):
    monkeypatch.setenv("TRANSCRIBE_PROVIDERS", "")
    with pytest.raises(JobError) as e:
        load_providers()
    assert e.value.code == "TRANSCRIBE_FAILED"
    assert "TRANSCRIBE_PROVIDERS" in str(e.value)


def test_cache_model_stabil_lintas_provider(env):
    # Kunci cache transkrip adalah (source_id, model). Bila nilainya mengikuti
    # id model tiap penyedia, fallback ke penyedia lain akan meleset dari cache
    # dan menagih ulang. Karena itu dipakai nama logis yang sama.
    assert cache_model() == "whisper-large-v3-turbo"


# --- parsing -------------------------------------------------------------


@pytest.mark.parametrize("fixture", ["deepinfra_ok.json", "groq_ok.json"])
def test_parse_response_menghasilkan_word_timestamp(fixture, env):
    result = parse_response("apa saja", _fixture(fixture), cache_model())
    assert isinstance(result, TranscriptResult)
    assert result.text.strip()
    assert len(result.words) > 0
    first = result.words[0]
    assert first.text.strip()
    assert first.end > first.start


@pytest.mark.parametrize("fixture", ["deepinfra_ok.json", "groq_ok.json"])
def test_word_timestamp_menaik_monoton(fixture, env):
    result = parse_response("apa saja", _fixture(fixture), cache_model())
    for a, b in zip(result.words, result.words[1:]):
        assert b.start >= a.start


def test_parse_response_menolak_respons_tanpa_words(env):
    with pytest.raises(JobError) as e:
        parse_response("deepinfra", {"text": "halo", "language": "id"}, cache_model())
    assert e.value.code == "TRANSCRIBE_FAILED"


def test_parse_response_memakai_nama_model_cache_bukan_model_provider(env):
    result = parse_response("deepinfra", _fixture("deepinfra_ok.json"), cache_model())
    assert result.model == "whisper-large-v3-turbo"


# --- biaya ---------------------------------------------------------------


def test_estimate_cost_sebanding_dengan_durasi(env):
    cfg = load_providers()[0]
    satu_jam = estimate_cost(cfg, 3600)
    dua_jam = estimate_cost(cfg, 7200)
    assert 0 < satu_jam < 0.10
    assert abs(dua_jam - satu_jam * 2) < 1e-9


# --- rantai fallback -----------------------------------------------------


def test_transcribe_memakai_provider_pertama_saat_berhasil(env, tmp_path: Path):
    audio = tmp_path / "a.opus"
    audio.write_bytes(b"x")
    seen = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(str(request.url))
        return httpx.Response(200, json=_fixture("deepinfra_ok.json"))

    result = transcribe(audio, 60, http=_client(handler))
    assert result.provider == "deepinfra"
    assert seen == ["https://deepinfra.test/v1/audio"]


def test_transcribe_jatuh_ke_provider_berikutnya_saat_yang_pertama_gagal(env, tmp_path: Path):
    audio = tmp_path / "a.opus"
    audio.write_bytes(b"x")
    seen = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(str(request.url))
        if len(seen) == 1:
            return httpx.Response(503, text="layanan tidak tersedia")
        return httpx.Response(200, json=_fixture("groq_ok.json"))

    result = transcribe(audio, 60, http=_client(handler))
    assert result.provider == "groq"
    assert seen == ["https://deepinfra.test/v1/audio", "https://groq.test/v1/audio"]


def test_biaya_mengikuti_provider_yang_benar_benar_dipakai(env, tmp_path: Path):
    audio = tmp_path / "a.opus"
    audio.write_bytes(b"x")
    n = []

    def handler(request: httpx.Request) -> httpx.Response:
        n.append(1)
        if len(n) == 1:
            return httpx.Response(503, text="down")
        return httpx.Response(200, json=_fixture("groq_ok.json"))

    result = transcribe(audio, 3600, http=_client(handler))
    # Tarif Groq, bukan DeepInfra: 0.0006 per menit x 60 menit.
    assert result.cost_usd == pytest.approx(0.036)


def test_provider_yang_tidak_mengembalikan_word_timestamp_dianggap_gagal(env, tmp_path: Path):
    """Tanpa word timestamp, caption karaoke dan Editor C tidak mungkin.
    Lebih baik jatuh ke provider berikutnya daripada menyimpan transkrip
    yang tidak dapat dipakai tahap berikutnya."""
    audio = tmp_path / "a.opus"
    audio.write_bytes(b"x")
    n = []

    def handler(request: httpx.Request) -> httpx.Response:
        n.append(1)
        if len(n) == 1:
            return httpx.Response(200, json={"text": "halo", "language": "id"})
        return httpx.Response(200, json=_fixture("groq_ok.json"))

    result = transcribe(audio, 60, http=_client(handler))
    assert result.provider == "groq"


def test_transcribe_gagal_bila_semua_provider_gagal(env, tmp_path: Path):
    audio = tmp_path / "a.opus"
    audio.write_bytes(b"x")

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, text="meledak")

    with pytest.raises(JobError) as e:
        transcribe(audio, 60, http=_client(handler))
    assert e.value.code == "TRANSCRIBE_FAILED"
    assert e.value.terminal is False


def test_api_key_tidak_bocor_ke_pesan_error(env, tmp_path: Path):
    audio = tmp_path / "a.opus"
    audio.write_bytes(b"x")

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, text="unauthorized: key RAHASIA-DEEPINFRA-123 ditolak")

    with pytest.raises(JobError) as e:
        transcribe(audio, 60, http=_client(handler))
    assert "RAHASIA" not in str(e.value)


def test_api_key_dikirim_sebagai_bearer(env, tmp_path: Path):
    audio = tmp_path / "a.opus"
    audio.write_bytes(b"x")
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request.headers.get("authorization", ""))
        return httpx.Response(200, json=_fixture("deepinfra_ok.json"))

    transcribe(audio, 60, http=_client(handler))
    assert seen == ["Bearer RAHASIA-DEEPINFRA-123"]


def test_providers_dapat_disuntikkan_untuk_pengujian(env, tmp_path: Path):
    audio = tmp_path / "a.opus"
    audio.write_bytes(b"x")
    custom = [
        ProviderConfig(
            name="sendiri",
            url="https://custom.test/v1/audio",
            key="k",
            model="m",
            usd_per_min=0.001,
        )
    ]

    def handler(request: httpx.Request) -> httpx.Response:
        assert str(request.url) == "https://custom.test/v1/audio"
        return httpx.Response(200, json=_fixture("groq_ok.json"))

    result = transcribe(audio, 60, http=_client(handler), providers=custom)
    assert result.provider == "sendiri"


def test_transcribe_logs_each_fallback_attempt_without_secrets(
    env, tmp_path: Path, caplog
):
    caplog.set_level(logging.INFO)
    audio = tmp_path / "private-audio.opus"
    audio.write_bytes(b"x")
    calls = 0

    def handler(_request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        if calls == 1:
            return httpx.Response(503, text="RAHASIA-DEEPINFRA-123")
        return httpx.Response(200, json=_fixture("groq_ok.json"))

    transcribe(audio, 60, http=_client(handler))

    events = [
        (record.event_name, record.event_fields)
        for record in caplog.records
        if getattr(record, "event_name", "").startswith("provider.request.")
    ]
    assert [name for name, _fields in events] == [
        "provider.request.failed",
        "provider.request.completed",
    ]
    assert [fields["provider"] for _name, fields in events] == [
        "deepinfra",
        "groq",
    ]
    assert events[-1][1]["result_count"] > 0
    assert "RAHASIA" not in caplog.text
    assert "private-audio" not in caplog.text


def test_transcribe_default_memakai_backend_lokal_tanpa_api_key(monkeypatch, tmp_path: Path):
    monkeypatch.delenv("TRANSCRIBE_PROVIDERS", raising=False)
    audio = tmp_path / "a.opus"
    audio.write_bytes(b"x")

    def local_fn(audio_path, duration_sec, env=None):
        assert audio_path == audio
        assert duration_sec == 60
        return TranscriptResult(
            language="id",
            text="halo lokal",
            words=[Word("halo", 0, 1)],
            provider="local_whisper",
            model="small",
            cost_usd=0.0,
        )

    result = transcribe(audio, 60, local_fn=local_fn)
    assert result.provider == "local_whisper"
    assert result.cost_usd == 0.0


def _write_audio(path: Path, seconds: int) -> None:
    with wave.open(str(path), "wb") as audio:
        audio.setparams((1, 2, 16_000, 0, "NONE", "not compressed"))
        audio.writeframes(bytes(seconds * 32_000))


def test_local_transcribe_mengubah_word_timestamp_model(tmp_path):
    audio = tmp_path / "clip.wav"
    _write_audio(audio, 2)
    from app.providers.local_transcription import transcribe_local

    class WordToken:
        def __init__(self, word, start, end):
            self.word, self.start, self.end = word, start, end

    class Segment:
        text = " halo dunia "
        start = 0.0
        end = 2.0
        words: ClassVar[list[WordToken]] = [
            WordToken(" halo", 0.0, 0.8),
            WordToken(" dunia", 0.8, 2.0),
        ]

    class Model:
        def transcribe(self, audio, **kwargs):
            return iter([Segment()]), type("Info", (), {"language": "id"})()

    result = transcribe_local(audio, 2, env={}, model=Model())
    assert result.provider == "local_whisper"
    assert result.cost_usd == 0.0
    assert [word.text for word in result.words] == ["halo", "dunia"]


@pytest.mark.parametrize(("key", "value"), [
    ("LOCAL_WHISPER_BEAM_SIZE", "0"),
    ("LOCAL_WHISPER_BEAM_SIZE", "fast"),
    ("LOCAL_WHISPER_VAD_MIN_SILENCE_MS", "-1"),
    ("LOCAL_WHISPER_VAD_MIN_SILENCE_MS", "fast"),
])
def test_invalid_local_speed_settings_fail_before_model_load(monkeypatch, tmp_path, key, value):
    from app.providers import local_transcription

    def unexpected_model_load(*args):
        pytest.fail("Loaded a model with invalid Whisper settings")

    monkeypatch.setattr(local_transcription, "_load_model", unexpected_model_load)
    audio = tmp_path / "unused.wav"
    env = {key: value}

    with pytest.raises(ValueError, match=key):
        local_transcription.transcribe_local(audio, 2, env=env)
    with pytest.raises(JobError, match=key) as error:
        transcribe(audio, 2, env=env)
    assert error.value.terminal


def test_local_whisper_accepts_zero_vad_silence(tmp_path):
    from app.providers.local_transcription import transcribe_local

    audio = tmp_path / "clip.wav"
    _write_audio(audio, 2)

    def run_model(samples, **settings):
        assert settings.get("vad_parameters") == {"min_silence_duration_ms": 0}
        return iter([SimpleNamespace(text="halo", start=0.0, end=1.0)]), SimpleNamespace(language="id")

    transcribe_local(audio, 2, env={"LOCAL_WHISPER_VAD_MIN_SILENCE_MS": "0"},
                     model=SimpleNamespace(transcribe=run_model))


def test_local_transcription_bounds_input_and_keeps_source_word_times(tmp_path, monkeypatch):
    from app.providers import local_transcription

    monkeypatch.setattr(local_transcription, "WINDOW_SECONDS", 4)
    monkeypatch.setattr(local_transcription, "OVERLAP_SECONDS", 1)
    audio = tmp_path / "long-clip.wav"
    _write_audio(audio, 9)

    windows = [
        [("opening", 0.3, 0.7), ("before", 3.5, 3.9), ("after", 4.3, 4.7)],
        [("before", 0.5, 0.9), ("after", 1.3, 1.7), ("middle", 4.6, 4.9), ("tail", 5.2, 5.6)],
        [("middle", 0.6, 0.9), ("tail", 1.2, 1.6)],
    ]
    lengths = []

    class Model:
        def transcribe(self, samples, *, language, word_timestamps, vad_filter, **settings):
            assert not isinstance(samples, str), "The full file was passed to Whisper."
            assert word_timestamps and vad_filter and language == "id"
            assert settings.get("beam_size") == 5
            assert settings.get("vad_parameters") == {"min_silence_duration_ms": 2000}
            tokens = windows[len(lengths)]
            lengths.append(len(samples))
            segment = SimpleNamespace(
                start=tokens[0][1],
                end=tokens[-1][2],
                text=" ".join(token[0] for token in tokens),
                words=[SimpleNamespace(word=text, start=start, end=end) for text, start, end in tokens],
            )
            return iter([segment]), SimpleNamespace(language=language)

    result = local_transcription.transcribe_local(audio, 2, env={}, model=Model())

    assert lengths == [80_000, 96_000, 32_000]
    assert result.text == "opening before after middle tail"
    assert [word.start for word in result.words] == pytest.approx([0.3, 3.5, 4.3, 7.6, 8.2])
    assert [word.end for word in result.words] == pytest.approx([0.7, 3.9, 4.7, 7.9, 8.6])
    assert result.timing_precision == "word"


def test_saved_local_timing_respects_integer_duration(tmp_path):
    def local(*args, **kwargs):
        return TranscriptResult('id', 'halo dunia', [Word('halo', 0, 2.4), Word('dunia', 2.4, 2.8)],
                                'local_whisper', 'small', 0)

    result = transcribe(tmp_path / 'saved.opus', 2, env={}, local_fn=local)

    assert result.words == [Word('halo', 0, 2)]
    assert result.local_fallback is False


@pytest.mark.parametrize('bad_words', [None, [], [Word('halo', 0, float('inf'))], [Word('halo', -1, 1)],
                                      [Word('halo', 0, 61)], [Word(' ', 0, 1)]])
def test_smaller_local_model_recovers_inside_single_slot(monkeypatch, tmp_path, bad_words):
    from app.providers import local_transcription

    audio = tmp_path / 'saved.opus'
    audio.write_bytes(b'saved audio')
    events = []

    @contextmanager
    def slot(conn, job):
        events.append('slot entered')
        yield
        events.append('slot released')

    def local(path, duration, *, env, fallback=False):
        assert path == audio
        assert duration == 60
        assert path.read_bytes() == b'saved audio'
        events.append('tiny' if fallback else 'small')
        if not fallback and bad_words is None:
            raise MemoryError('model memory allocation failed')
        words = [Word('halo', 0, 1)] if fallback else bad_words
        return TranscriptResult('id', 'halo', words, 'local_whisper', events[-1], 0, local_fallback=fallback)

    monkeypatch.setattr('app.providers.transcription.local_whisper_slot', slot)
    monkeypatch.setattr(local_transcription, 'release_local_model', lambda: events.append('model released'))

    result = transcribe(audio, 60, env={}, local_fn=local)

    assert (result.model, result.local_fallback) == ('tiny', True)
    assert events == ['slot entered', 'small', 'model released', 'tiny', 'model released', 'slot released']


def test_failed_primary_model_is_destroyed_before_local_fallback(monkeypatch, tmp_path):
    from app.providers import local_transcription

    primary = None
    models = []

    class Model:
        def __init__(self, name, *, device, compute_type, local_files_only):
            nonlocal primary
            self.name = name
            models.append((name, local_files_only))
            if name == 'base':
                primary = weakref.ref(self)
            else:
                assert primary() is None

        def transcribe(self, _audio, **kwargs):
            assert kwargs.get("beam_size") == 1
            assert kwargs.get("vad_parameters") == {"min_silence_duration_ms": 1500}
            def segments():
                if self.name == 'base':
                    raise RuntimeError('lazy model execution failed')
                yield SimpleNamespace(text='halo', start=0.0, end=1.0, words=None)
            return segments(), SimpleNamespace(language='id')

    audio = tmp_path / 'clip.wav'
    _write_audio(audio, 2)
    monkeypatch.setattr('faster_whisper.WhisperModel', Model)
    local_transcription.release_local_model()
    result = transcribe(audio, 2, env={
        'LOCAL_WHISPER_MODEL': 'base',
        'LOCAL_WHISPER_BEAM_SIZE': '1',
        'LOCAL_WHISPER_VAD_MIN_SILENCE_MS': '1500',
        'LOCAL_WHISPER_FALLBACK_PATH': 'provisioned/tiny',
    })

    assert models == [('base', False), ('provisioned/tiny', True)]
    assert (result.model, result.local_fallback) == ('tiny', True)


@pytest.mark.parametrize(('env', 'expired', 'expected'), [
    ({}, False, [False, True]),
    ({'LOCAL_WHISPER_MODEL': 'tiny.en'}, False, [False]),
    ({}, True, [False]),
])
def test_no_usable_speech_fails_with_bounded_local_attempts(tmp_path, env, expired, expected):
    calls = []

    def local(audio, duration, *, env, fallback=False):
        calls.append(fallback)
        return TranscriptResult('id', '', [], 'local_whisper', 'tiny' if fallback else 'small', 0)

    job = SimpleNamespace(deadline_at=datetime.now(UTC) - timedelta(seconds=1) if expired else None)
    with pytest.raises(JobError, match='no usable timed words') as error:
        transcribe(tmp_path / 'saved.opus', 60, env=env, local_fn=local, job=job)

    assert (error.value.code, error.value.terminal) == ('TRANSCRIBE_FAILED', True)
    assert calls == expected


def test_optional_clip_caption_uses_the_local_slot_without_fallback(monkeypatch, tmp_path):
    calls = []

    @contextmanager
    def slot(conn, job):
        calls.append('entered')
        try:
            yield
        finally:
            calls.append('released')

    def local(audio, duration, *, env, fallback=False):
        calls.append('tiny' if fallback else 'small')
        raise RuntimeError('model unavailable')

    monkeypatch.setattr('app.providers.transcription.local_whisper_slot', slot)

    with pytest.raises(RuntimeError, match='model unavailable'):
        transcribe(tmp_path / 'saved.opus', 60, env={}, local_fn=local,
                   job=SimpleNamespace(deadline_at=None), optional=True)

    assert calls == ['entered', 'small', 'released']


@pytest.mark.parametrize("silent_middle", [False, True])
def test_local_transcription_resumes_completed_windows(tmp_path, monkeypatch, silent_middle):
    from app.providers import local_transcription

    monkeypatch.setattr(local_transcription, "WINDOW_SECONDS", 4)
    monkeypatch.setattr(local_transcription, "OVERLAP_SECONDS", 1)
    audio = tmp_path / "long-clip.wav"
    _write_audio(audio, 9)
    tokens = [
        [("opening", 0.3, 0.7), ("before", 3.5, 3.9), ("after", 4.3, 4.7)],
        [] if silent_middle else [("before", 0.5, 0.9), ("after", 1.3, 1.7), ("middle", 4.6, 4.9)],
        [("middle", 0.6, 0.9), ("tail", 1.2, 1.6)],
    ]

    class StopDuringWindow(BaseException):
        pass

    class Checkpoints:
        def __init__(self):
            self.results = {}

        def restore(self, ordinal, start_sample, end_sample):
            return self.results.get((ordinal, start_sample, end_sample))

        def save(self, ordinal, start_sample, end_sample, result):
            self.results[ordinal, start_sample, end_sample] = result

    def model(calls, interrupt=False):
        def run(samples, **settings):
            ordinal = [80_000, 96_000, 32_000].index(len(samples))
            calls.append(ordinal)

            def segments():
                for text, start, end in tokens[ordinal]:
                    word = SimpleNamespace(word=text, start=start, end=end)
                    yield SimpleNamespace(text=text, start=start, end=end, words=[word])
                if interrupt and ordinal == 2:
                    raise StopDuringWindow()

            return segments(), SimpleNamespace(language="id")

        return SimpleNamespace(transcribe=run)

    uninterrupted = local_transcription.transcribe_local(audio, 9, env={}, model=model([]))
    checkpoints = Checkpoints()
    first_calls = []
    with pytest.raises(StopDuringWindow):
        local_transcription.transcribe_local(audio, 9, env={}, model=model(first_calls, interrupt=True),
                                             checkpoints=checkpoints)
    assert first_calls == [0, 1, 2]
    assert list(checkpoints.results) == [(0, 0, 64_000), (1, 64_000, 128_000)]
    if silent_middle:
        assert checkpoints.results[1, 64_000, 128_000].words == ()

    resumed_calls = []
    resumed = local_transcription.transcribe_local(
        audio, 9, env={}, model=model(resumed_calls), checkpoints=checkpoints,
    )

    assert resumed_calls == [2]
    assert resumed == uninterrupted
    assert list(checkpoints.results) == [(0, 0, 64_000), (1, 64_000, 128_000), (2, 128_000, 144_000)]
    assert [word.text for word in resumed.words].count("before") == 1
    assert [word.text for word in resumed.words].count("after") == int(not silent_middle)


def test_resolve_whisper_profile_uses_cached_revision_and_effective_settings(tmp_path, monkeypatch):
    from app.providers.local_transcription import resolve_whisper_profile

    revision = "a" * 40
    snapshot = tmp_path / "models--Systran--faster-whisper-base" / "snapshots" / revision
    snapshot.mkdir(parents=True)
    (snapshot / "model.bin").write_bytes(b"model")
    (snapshot / "tokenizer.json").write_text("{}", encoding="utf-8")

    def download(model, *, local_files_only):
        assert (model, local_files_only) == ("base", True)
        return str(snapshot)

    monkeypatch.setattr("faster_whisper.download_model", download)
    profile = resolve_whisper_profile({
        "LOCAL_WHISPER_MODEL": "base", "LOCAL_WHISPER_BEAM_SIZE": "1",
        "LOCAL_WHISPER_VAD_MIN_SILENCE_MS": "1250",
    })
    assert profile.model_path == str(snapshot)
    assert revision in profile.artifact_id
    assert (profile.language, profile.device, profile.compute_type, profile.beam_size, profile.vad_min_silence_ms) == (
        "id", "cpu", "int8", 1, 1250,
    )


def test_resolve_whisper_profile_distinguishes_changed_model_artifact(tmp_path):
    from app.providers.local_transcription import resolve_whisper_profile

    model_file = tmp_path / "model.bin"
    model_file.write_bytes(b"original weights")
    (tmp_path / "tokenizer.json").write_text("{}", encoding="utf-8")
    profile = resolve_whisper_profile({"LOCAL_WHISPER_FALLBACK_PATH": str(tmp_path)}, fallback=True)
    model_file.write_bytes(b"changed weights!")
    updated = resolve_whisper_profile({"LOCAL_WHISPER_FALLBACK_PATH": str(tmp_path)}, fallback=True)

    assert profile.model_name == updated.model_name == "tiny"
    assert profile.model_path == updated.model_path
    assert profile.artifact_id != updated.artifact_id
