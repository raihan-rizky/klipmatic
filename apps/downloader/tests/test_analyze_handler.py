import json
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock

import psycopg
import pytest

from app.crypto import ApiKeyRecord
from app.errors import JobDeferred, JobError, StaleAttempt
from app.handlers.analyze import compute_input_hash, handle_analyze
from app.providers.analysis_recovery import MAX_CALLS, PUBLISH_SECONDS
from app.providers.llm import nebius_key_from_env, nine_router_key_from_env
from app.queue import Job, claim_job
from tests.pipeline_fakes import claimed_job

LLM_OUTPUT = json.dumps(
    {
        "candidates": [
            {
                "start_sec": 10,
                "end_sec": 80,
                "score": 0.9,
                "title": "Satu",
                "hook_text": "Hook satu",
                "reason": "Alasan",
            },
            {
                "start_sec": 100,
                "end_sec": 170,
                "score": 0.7,
                "title": "Dua",
                "hook_text": "Hook dua",
                "reason": "Alasan",
            },
        ]
    }
)

TRANSCRIPT = {
    "language": "id",
    "text": "...",
    "provider": "deepinfra",
    "model": "whisper-large-v3-turbo",
    "words": [{"text": "kata", "start": float(i), "end": float(i) + 0.4} for i in range(200)],
}

KEY = ApiKeyRecord(
    id="k", provider="gemini", base_url=None, model="gemini-3.1-flash-lite", secret="s"
)


def _setup(conn, email: str = "a@test.id", external_id: str = "analisis001"):
    uid = conn.execute(
        "insert into auth.users (email) values (%s) returning id", (email,)
    ).fetchone()[0]
    conn.execute("insert into profiles (user_id) values (%s)", (uid,))
    sid = conn.execute(
        """
        insert into sources (kind, external_id, is_public, url_original, status, duration_sec)
        values ('youtube', %s, true, 'https://youtu.be/x', 'ready', 300)
        returning id
        """,
        (external_id,),
    ).fetchone()[0]
    conn.execute(
        """insert into transcripts (source_id, provider, model, language, r2_key, word_count)
           values (%s, 'deepinfra', 'whisper-large-v3-turbo', 'id', 'transcripts/t.json', 200)""",
        (sid,),
    )
    pid = conn.execute(
        "insert into projects (user_id, source_id, title) values (%s, %s, 'p') returning id",
        (uid, sid),
    ).fetchone()[0]
    conn.commit()
    return str(uid), str(sid), str(pid)


def _job(conn, source_id: str, project_id: str, user_id: str) -> Job:
    payload = {"source_id": source_id, "project_id": project_id}
    return claimed_job(conn, 'analyze', payload, user_id=user_id, project_id=project_id)


@pytest.fixture
def deps(monkeypatch):
    storage = MagicMock()
    storage.get_bytes.return_value = json.dumps(TRANSCRIPT).encode()
    monkeypatch.setattr(
        "app.handlers.analyze.load_api_key", lambda conn, uid, provider=None: KEY
    )
    return {"storage": storage, "call": lambda key, prompt: LLM_OUTPUT}


def test_menulis_kandidat_dan_mencatat_llm_run(conn, deps):
    uid, sid, pid = _setup(conn)
    handle_analyze(conn, _job(conn, sid, pid, uid), **deps)

    rows = conn.execute(
        "select title, hook_text, start_sec, end_sec, score, transcript_slice, base_score, analysis_evidence "
        "from clip_candidates where project_id = %s order by score desc",
        (pid,),
    ).fetchall()
    assert [r[0] for r in rows] == ["Satu", "Dua"]
    assert rows[0][1] == "Hook satu"
    assert float(rows[0][2]) == 10.0
    assert rows[0][5]
    assert rows[0][4] == rows[0][6]
    assert rows[0][7]['transcript']['timing'] == 'word'

    run = conn.execute(
        "select provider, model, prompt_version, input_hash from llm_runs where source_id = %s",
        (sid,),
    ).fetchone()
    assert run[0] == "gemini"
    assert run[2] == "highlights_v2"
    assert len(run[3]) == 64


def test_analysis_queues_top_two_previews_separately_from_the_thumbnail_pipeline(conn, deps):
    result = json.loads(LLM_OUTPUT)
    result['candidates'].append({
        'title': 'Tiga', 'hook_text': 'Hook tiga', 'reason': 'Alasan',
        'start_sec': 180, 'end_sec': 250, 'score': .5,
    })
    deps['call'] = lambda *_: json.dumps(result)
    uid, sid, pid = _setup(conn)
    handle_analyze(conn, _job(conn, sid, pid, uid), **deps)

    previews = conn.execute('''select c.title, j.priority from jobs j join clip_candidates c
        on j.payload->>'candidate_id' = c.id::text
        where j.project_id = %s and j.type = 'render_candidate_preview' order by c.score desc''', (pid,)).fetchall()
    assert previews == [('Satu', 5), ('Dua', 0)]
    assert conn.execute("select count(*) from clip_candidates where project_id = %s and preview_status = 'deferred'",
                        (pid,)).fetchone() == (3,)
    assert conn.execute("select payload->>'preview_strategy', priority from jobs where project_id = %s and type = 'prepare_thumbnails'",
                        (pid,)).fetchone() == ('on_demand', 0)


def test_replacing_the_transcript_object_recomputes_the_shared_result(conn, deps):
    uid, sid, first = _setup(conn)
    handle_analyze(conn, _job(conn, sid, first, uid), **deps)
    old_id = conn.execute("select id from transcripts where source_id=%s", (sid,)).fetchone()[0]
    conn.execute("update transcripts set r2_key='transcripts/second.json' where id=%s", (old_id,))
    second = conn.execute("insert into projects (user_id,source_id,title) values (%s,%s,'second') returning id",
                          (uid, sid)).fetchone()[0]
    conn.commit()
    deps['storage'].get_bytes.return_value = json.dumps({**TRANSCRIPT, 'timing_precision': 'estimated'}).encode()
    calls = []
    deps['call'] = lambda *_: calls.append(True) or LLM_OUTPUT
    handle_analyze(conn, _job(conn, sid, str(second), uid), **deps)
    assert calls == [True]
    assert conn.execute('select count(distinct input_hash) from llm_runs where source_id=%s', (sid,)).fetchone() == (2,)
    assert conn.execute("select distinct analysis_evidence->'transcript'->>'timing' from clip_candidates where project_id=%s",
                        (second,)).fetchone() == ('estimated',)


def test_analysis_reads_the_newest_transcript_object_when_a_source_has_two_models(conn, deps):
    uid, sid, project = _setup(conn)
    conn.execute('''insert into transcripts (source_id,provider,model,language,r2_key,word_count,created_at)
        values (%s,'youtube_caption','another-model','id','transcripts/latest.json',200,clock_timestamp())''', (sid,))
    conn.commit()
    handle_analyze(conn, _job(conn, sid, project, uid), **deps)
    deps['storage'].get_bytes.assert_called_once_with('transcripts/latest.json')


def test_nebius_env_didahulukan_atas_byok_user(conn, deps, monkeypatch):
    uid, sid, pid = _setup(conn, external_id="analisis-nebius")
    monkeypatch.setenv("NEBIUS_API_KEY", "nebius-rahasia")
    monkeypatch.setenv("NEBIUS_MODEL", "meta-llama/Llama-3.3-70B-Instruct")
    seen = []
    deps["call"] = lambda key, prompt: seen.append(key) or LLM_OUTPUT

    handle_analyze(conn, _job(conn, sid, pid, uid), **deps)

    assert len(seen) == 1
    assert seen[0].id == "env:nebius"
    assert seen[0].provider == "openai_compat"
    assert seen[0].model == "meta-llama/Llama-3.3-70B-Instruct"
    assert "nebius-rahasia" not in repr(seen[0])
    run = conn.execute(
        "select provider, model from llm_runs where source_id = %s", (sid,)
    ).fetchone()
    assert run == ("openai_compat", "meta-llama/Llama-3.3-70B-Instruct")


def test_kandidat_terhubung_ke_llm_run(conn, deps):
    uid, sid, pid = _setup(conn)
    handle_analyze(conn, _job(conn, sid, pid, uid), **deps)
    n = conn.execute(
        "select count(*) from clip_candidates c join llm_runs r on r.id = c.llm_run_id "
        "where c.project_id = %s",
        (pid,),
    ).fetchone()[0]
    assert n == 2


def test_cache_hit_tidak_memanggil_llm_lagi(conn, deps):
    uid, sid, pid = _setup(conn)
    handle_analyze(conn, _job(conn, sid, pid, uid), **deps)

    pid2 = conn.execute(
        "insert into projects (user_id, source_id, title) values (%s, %s, 'p2') returning id",
        (uid, sid),
    ).fetchone()[0]
    conn.commit()

    calls = []
    deps["call"] = lambda key, prompt: calls.append(1) or LLM_OUTPUT
    handle_analyze(conn, _job(conn, sid, str(pid2), uid), **deps)

    assert calls == []
    assert (
        conn.execute(
            "select count(*) from clip_candidates where project_id = %s", (pid2,)
        ).fetchone()[0]
        == 2
    )
    assert conn.execute("select count(*) from llm_runs where source_id = %s", (sid,)).fetchone()[
        0
    ] == 1


def test_cache_dipakai_bersama_lintas_user_pada_sumber_publik(conn, deps):
    """Inti penghematan spec §8: user kedua pada video publik yang sama tidak
    membayar apa pun ke provider LLM-nya sendiri."""
    uid, sid, pid = _setup(conn)
    handle_analyze(conn, _job(conn, sid, pid, uid), **deps)

    uid2 = conn.execute(
        "insert into auth.users (email) values ('b@test.id') returning id"
    ).fetchone()[0]
    conn.execute("insert into profiles (user_id) values (%s)", (uid2,))
    pid2 = conn.execute(
        "insert into projects (user_id, source_id, title) values (%s, %s, 'p') returning id",
        (uid2, sid),
    ).fetchone()[0]
    conn.commit()

    calls = []
    deps["call"] = lambda key, prompt: calls.append(1) or LLM_OUTPUT
    handle_analyze(conn, _job(conn, sid, str(pid2), str(uid2)), **deps)

    assert calls == []
    assert (
        conn.execute(
            "select count(*) from clip_candidates where project_id = %s", (pid2,)
        ).fetchone()[0]
        == 2
    )


def test_work_key_tracks_revision_provider_order_and_actual_model():
    other = replace(KEY, model='other-model')
    revision = ('transcript-id', 'transcripts/first.json', 300, 'highlights_v2')
    primary = compute_input_hash(*revision, (KEY, other), 0)
    swapped = compute_input_hash(*revision, (other, KEY), 0)
    fallback = compute_input_hash(*revision, (KEY, other), 1)
    endpoint = compute_input_hash(*revision, (replace(KEY, base_url='https://another.test'), other), 0)
    second = compute_input_hash('transcript-id', 'transcripts/second.json', 300, 'highlights_v2', (KEY, other), 0)
    assert len({primary, swapped, fallback, endpoint, second}) == 5
    rotated = compute_input_hash(*revision, (replace(KEY, id='next', secret='new-secret'), other), 0)
    assert rotated == primary


def test_transkrip_belum_ada_ditolak_terminal(conn, deps):
    uid, sid, pid = _setup(conn)
    conn.execute("delete from transcripts where source_id = %s", (sid,))
    conn.commit()
    with pytest.raises(JobError) as e:
        handle_analyze(conn, _job(conn, sid, pid, uid), **deps)
    assert e.value.terminal is True


def test_keluaran_llm_cacat_tidak_menulis_apa_pun(conn, deps):
    uid, sid, pid = _setup(conn)
    deps["call"] = lambda key, prompt: "maaf saya tidak bisa"
    with pytest.raises(JobDeferred):
        handle_analyze(conn, _job(conn, sid, pid, uid), **deps)
    assert (
        conn.execute(
            "select count(*) from clip_candidates where project_id = %s", (pid,)
        ).fetchone()[0]
        == 0
    )
    assert conn.execute("select count(*) from llm_runs where source_id = %s", (sid,)).fetchone()[
        0
    ] == 0


def test_key_byok_tidak_valid_gagal_terminal(conn, deps, monkeypatch):
    uid, sid, pid = _setup(conn)

    def no_key(conn_, uid_, provider=None):
        raise JobError("BYOK_INVALID", "user belum menyimpan API key", terminal=True)

    monkeypatch.setattr("app.handlers.analyze.load_api_key", no_key)
    with pytest.raises(JobError) as e:
        handle_analyze(conn, _job(conn, sid, pid, uid), **deps)
    assert e.value.code == "BYOK_INVALID"
    assert e.value.terminal is True


def test_menjalankan_ulang_pada_proyek_sama_tidak_menggandakan_kandidat(conn, deps):
    """Job dapat dicoba ulang setelah kegagalan sementara. Tanpa penjagaan,
    percobaan kedua menambah sepuluh kandidat lagi ke proyek yang sama."""
    uid, sid, pid = _setup(conn)
    job = _job(conn, sid, pid, uid)
    handle_analyze(conn, job, **deps)
    handle_analyze(conn, job, **deps)

    n = conn.execute(
        "select count(*) from clip_candidates where project_id = %s", (pid,)
    ).fetchone()[0]
    assert n == 2


def test_analyze_enqueues_thumbnail_job(conn, deps):
    uid, sid, pid = _setup(conn, external_id="analysis-thumb-job")
    handle_analyze(conn, _job(conn, sid, pid, uid), **deps)

    row = conn.execute(
        "select type, payload, user_id, project_id from jobs "
        "where type = 'prepare_thumbnails' and project_id = %s",
        (pid,),
    ).fetchone()
    assert row[0] == "prepare_thumbnails"
    assert row[1]["source_id"] == sid
    assert row[1]["project_id"] == pid
    assert str(row[2]) == uid
    assert str(row[3]) == pid


def test_analyze_retry_keeps_one_active_thumbnail_job(conn, deps):
    uid, sid, pid = _setup(conn, external_id="analysis-thumb-retry")
    job = _job(conn, sid, pid, uid)
    handle_analyze(conn, job, **deps)
    handle_analyze(conn, job, **deps)

    count = conn.execute(
        "select count(*) from jobs where type='prepare_thumbnails' "
        "and project_id=%s and status in ('queued','running')",
        (pid,),
    ).fetchone()[0]
    assert count == 1


def test_analyze_defers_render_until_thumbnail_continuation(conn, deps):
    uid, sid, pid = _setup(conn, external_id="analysis-render-job")
    handle_analyze(conn, _job(conn, sid, pid, uid), **deps)

    row = conn.execute(
        "select type, payload, user_id, project_id from jobs "
        "where type = 'render_previews' and project_id = %s",
        (pid,),
    ).fetchone()
    assert row is None


def test_analyze_retry_keeps_only_one_continuation(conn, deps):
    uid, sid, pid = _setup(conn, external_id="analysis-render-retry")
    job = _job(conn, sid, pid, uid)
    handle_analyze(conn, job, **deps)
    handle_analyze(conn, job, **deps)

    count = conn.execute(
        "select count(*) from jobs where continuation_of is not null "
        "and project_id=%s and status in ('queued','running')",
        (pid,),
    ).fetchone()[0]
    assert count == 1


def test_reanalysis_deletes_replaced_thumbnail_object(conn, deps):
    uid, sid, pid = _setup(conn, external_id="analysis-thumb-cleanup")
    handle_analyze(conn, _job(conn, sid, pid, uid), **deps)
    conn.execute(
        "update clip_candidates set thumbnail_status='ready', "
        "thumbnail_r2_key='candidate-thumbnails/old.webp' where project_id=%s",
        (pid,),
    )
    conn.commit()

    handle_analyze(conn, _job(conn, sid, pid, uid), **deps)

    deps["storage"].delete.assert_called_with("candidate-thumbnails/old.webp")


def test_stale_analyzer_cannot_publish_run_or_candidates(conn, deps):
    uid, sid, pid = _setup(conn)
    job = _job(conn, sid, pid, uid)

    def reclaimed(key, prompt):
        conn.execute("update jobs set locked_by='new-owner',attempts=2 where id=%s", (job.id,))
        conn.commit()
        return LLM_OUTPUT

    deps['call'] = reclaimed
    with pytest.raises(StaleAttempt):
        handle_analyze(conn, job, **deps)
    conn.rollback()
    assert conn.execute('select count(*) from llm_runs').fetchone()[0] == 0
    assert conn.execute('select count(*) from clip_candidates').fetchone()[0] == 0
    assert conn.execute('select count(*) from jobs where continuation_of=%s', (job.id,)).fetchone()[0] == 0


def test_analyze_lost_ack_preserves_candidate_identity(conn, deps):
    uid, sid, pid = _setup(conn)
    job = _job(conn, sid, pid, uid)
    handle_analyze(conn, job, **deps)
    before = conn.execute('select id from clip_candidates order by id').fetchall()
    handle_analyze(conn, job, **deps)
    assert conn.execute('select id from clip_candidates order by id').fetchall() == before
    assert conn.execute('select status from jobs where id=%s', (job.id,)).fetchone() == ('done',)
    assert conn.execute('select count(*) from jobs where continuation_of=%s', (job.id,)).fetchone()[0] == 1


def test_analyze_commit_failure_rolls_back_paid_result_and_candidates(conn, deps):
    uid, sid, pid = _setup(conn)
    job = _job(conn, sid, pid, uid)
    conn.execute("""create function fail_analyze_commit() returns trigger language plpgsql as $$
        begin raise exception 'interrupted finalization'; end $$;
        create constraint trigger fail_analyze_commit after insert on jobs
        deferrable initially deferred for each row execute function fail_analyze_commit();""")
    conn.commit()
    with pytest.raises(psycopg.Error, match='interrupted finalization'):
        handle_analyze(conn, job, **deps)
    conn.rollback()
    assert conn.execute('select count(*) from llm_runs').fetchone()[0] == 0
    assert conn.execute('select count(*) from clip_candidates').fetchone()[0] == 0
    assert conn.execute('select status from jobs where id=%s', (job.id,)).fetchone() == ('running',)


def test_nine_router_is_default_when_operator_and_user_keys_are_absent(conn, deps, monkeypatch):
    uid, sid, pid = _setup(conn, external_id="analysis-router-default")
    for name in ("LLM_API_KEY", "NEBIUS_API_KEY", "LLM_BASE_URL", "NEBIUS_BASE_URL"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("HYPERFRAMES_9ROUTER_API_KEY", "test-router-secret")
    monkeypatch.setenv("HYPERFRAMES_9ROUTER_BASE_URL", "http://router.test/v1")

    def no_user_key(conn_, user_id, provider=None):
        raise JobError("BYOK_INVALID", "user belum menyimpan API key", terminal=True)

    monkeypatch.setattr("app.handlers.analyze.load_api_key", no_user_key)
    seen = []
    deps["call"] = lambda key, prompt: seen.append(key) or LLM_OUTPUT

    handle_analyze(conn, _job(conn, sid, pid, uid), **deps)

    assert [(key.id, key.model) for key in seen] == [("env:9router", "cx/gpt-6-luna")]
    run = conn.execute(
        "select provider, model from llm_runs where source_id = %s", (sid,)
    ).fetchone()
    assert run == ("openai_compat", "cx/gpt-6-luna")


def test_user_byok_takes_precedence_over_router_when_operator_key_is_empty(conn, deps, monkeypatch):
    uid, sid, pid = _setup(conn, external_id="analysis-router-byok-first")
    for name in ("LLM_API_KEY", "NEBIUS_API_KEY", "LLM_BASE_URL", "NEBIUS_BASE_URL"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("HYPERFRAMES_9ROUTER_API_KEY", "test-router-secret")
    monkeypatch.setenv("HYPERFRAMES_9ROUTER_BASE_URL", "http://router.test/v1")
    seen = []
    deps["call"] = lambda key, prompt: seen.append(key) or LLM_OUTPUT

    handle_analyze(conn, _job(conn, sid, pid, uid), **deps)

    assert [(key.id, key.model) for key in seen] == [(KEY.id, KEY.model)]


def test_failed_operator_llm_key_falls_back_to_router(conn, deps, monkeypatch):
    uid, sid, pid = _setup(conn, external_id="analysis-router-primary-failed")
    monkeypatch.setenv("LLM_API_KEY", "test-primary-secret")
    monkeypatch.setenv("LLM_BASE_URL", "https://primary.test/v1")
    monkeypatch.setenv("LLM_MODEL", "primary-model")
    monkeypatch.setenv("HYPERFRAMES_9ROUTER_API_KEY", "test-router-secret")
    monkeypatch.setenv("HYPERFRAMES_9ROUTER_BASE_URL", "http://router.test/v1")
    seen = []

    def fail_primary_then_succeed(key, prompt):
        seen.append(key)
        if len(seen) == 1:
            raise JobError("BYOK_INVALID", "primary provider rejected credential", terminal=True)
        return LLM_OUTPUT

    deps["call"] = fail_primary_then_succeed
    handle_analyze(conn, _job(conn, sid, pid, uid), **deps)

    assert [(key.id, key.model) for key in seen] == [
        ("env:llm", "primary-model"),
        ("env:9router", "cx/gpt-6-luna"),
    ]
    run = conn.execute(
        "select provider, model, input_hash from llm_runs where source_id = %s", (sid,)
    ).fetchone()
    transcript_id, transcript_key = conn.execute(
        "select id,r2_key from transcripts where source_id=%s", (sid,)).fetchone()
    assert run[:2] == ("openai_compat", "cx/gpt-6-luna")
    routes = (nebius_key_from_env(), nine_router_key_from_env())
    assert run[2] == compute_input_hash(str(transcript_id), transcript_key, 300, 'highlights_v2', routes, 1)


def test_failed_user_byok_is_treated_as_unusable_and_falls_back_to_router(conn, deps, monkeypatch):
    uid, sid, pid = _setup(conn, external_id="analysis-router-byok-failed")
    for name in ("LLM_API_KEY", "NEBIUS_API_KEY", "LLM_BASE_URL", "NEBIUS_BASE_URL"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("HYPERFRAMES_9ROUTER_API_KEY", "test-router-secret")
    monkeypatch.setenv("HYPERFRAMES_9ROUTER_BASE_URL", "http://router.test/v1")
    seen = []

    def fail_byok_then_succeed(key, prompt):
        seen.append(key)
        if len(seen) == 1:
            raise JobError("BYOK_INVALID", "user credential rejected", terminal=True)
        return LLM_OUTPUT

    deps["call"] = fail_byok_then_succeed
    handle_analyze(conn, _job(conn, sid, pid, uid), **deps)

    assert [(key.id, key.model) for key in seen] == [
        (KEY.id, KEY.model),
        ("env:9router", "cx/gpt-6-luna"),
    ]


def _resume_analysis(conn, job, worker):
    conn.execute("update jobs set run_after=clock_timestamp() where id=%s", (job.id,))
    conn.commit()
    resumed = claim_job(conn, worker, ('analyze',))
    assert resumed is not None and resumed.id == job.id
    return resumed


def test_provider_can_recover_before_the_shared_window_expires(conn, deps):
    uid, sid, project = _setup(conn)
    follower = conn.execute(
        "insert into projects (user_id,source_id,title) values (%s,%s,'follower') returning id",
        (uid, sid),
    ).fetchone()[0]
    conn.commit()
    job = _job(conn, sid, project, uid)
    other = _job(conn, sid, str(follower), uid)
    calls = []

    def provider(*args):
        calls.append(True)
        if len(calls) == 1:
            with pytest.raises(JobDeferred):
                handle_analyze(conn, other, **deps)
            raise JobError("LLM_BAD_OUTPUT", "Temporary provider failure")
        return LLM_OUTPUT

    deps["call"] = provider
    with pytest.raises(JobDeferred):
        handle_analyze(conn, job, **deps)
    assert calls == [True]
    assert conn.execute("""
        select count(distinct analysis_provider_run_id) from jobs where id in (%s,%s)
    """, (job.id, other.id)).fetchone() == (1,)

    conn.execute("update analysis_provider_cooldowns set retry_at=clock_timestamp()")
    handle_analyze(conn, _resume_analysis(conn, job, 'recovered-provider'), **deps)
    handle_analyze(conn, _resume_analysis(conn, other, 'restarted-follower'), **deps)
    assert calls == [True, True]
    assert conn.execute("select count(*), count(distinct llm_run_id) from clip_candidates").fetchone() == (4, 1)
    assert conn.execute("select count(*) from clip_candidates where analysis_evidence ? 'origin'").fetchone() == (0,)


def test_budget_exhaustion_parks_until_cutoff_then_publishes_fallback(conn, deps):
    uid, sid, project = _setup(conn)
    follower = conn.execute(
        "insert into projects (user_id,source_id,title) values (%s,%s,'waiting follower') returning id",
        (uid, sid),
    ).fetchone()[0]
    conn.commit()
    job = _job(conn, sid, project, uid)
    conn.execute("update jobs set max_attempts=1 where id=%s", (job.id,))
    conn.commit()
    calls = []

    def provider(*args):
        calls.append(True)
        raise JobError("LLM_BAD_OUTPUT", retry_after=datetime.now(timezone.utc) + timedelta(minutes=2))

    deps["call"] = provider
    with pytest.raises(JobDeferred):
        handle_analyze(conn, job, **deps)
    first_failure, cutoff, retry_at, phase = conn.execute("""
        select r.first_failure_at,r.cutoff_at,j.run_after,j.execution_meta->>'reason'
        from analysis_provider_runs r join jobs j on j.analysis_provider_run_id=r.id where j.id=%s
    """, (job.id,)).fetchone()
    assert cutoff - first_failure == timedelta(minutes=5)
    assert timedelta(seconds=119) <= retry_at - first_failure <= timedelta(minutes=2)
    assert phase == 'PROVIDER_WAIT'
    follower_job = _job(conn, sid, str(follower), uid)
    with pytest.raises(JobDeferred):
        handle_analyze(conn, follower_job, **deps)

    conn.execute("update analysis_provider_runs set calls=%s", (MAX_CALLS,))
    with pytest.raises(JobDeferred):
        handle_analyze(conn, _resume_analysis(conn, job, 'budget-wait'), **deps)
    assert calls == [True]
    assert conn.execute("select run_after from jobs where id=%s", (job.id,)).fetchone() == (cutoff,)
    assert conn.execute("select count(*) from clip_candidates").fetchone() == (0,)

    conn.execute("update analysis_provider_runs set cutoff_at=clock_timestamp()")
    resumed = _resume_analysis(conn, job, 'local-fallback')
    handle_analyze(conn, resumed, **deps)
    candidates = conn.execute("""
        select id,start_sec,end_sec,title,hook_text,analysis_evidence->>'origin'
        from clip_candidates where project_id=%s order by start_sec
    """, (project,)).fetchall()
    assert candidates
    assert all(0 <= start < end <= 300 and 30 <= end - start <= 90 and title and hook
               and origin == 'transcript_fallback' for _, start, end, title, hook, origin in candidates)
    assert conn.execute("""
        select output->>'origin', length(output->>'transcriptRevision') from llm_runs
    """).fetchone() == ('transcript_fallback', 64)
    handle_analyze(conn, resumed, **deps)
    handle_analyze(conn, _resume_analysis(conn, follower_job, 'local-fallback-follower'), **deps)
    assert conn.execute("select count(*) from jobs where type='prepare_thumbnails'").fetchone() == (2,)
    assert conn.execute("select count(distinct llm_run_id) from clip_candidates").fetchone() == (1,)
    assert calls == [True]

    second = conn.execute(
        "insert into projects (user_id,source_id,title) values (%s,%s,'fresh analysis') returning id",
        (uid, sid),
    ).fetchone()[0]
    conn.execute("update analysis_provider_cooldowns set retry_at=clock_timestamp()")
    conn.commit()
    deps["call"] = lambda *_: LLM_OUTPUT
    handle_analyze(conn, _job(conn, sid, str(second), uid), **deps)
    assert conn.execute("select count(*) from llm_runs").fetchone() == (2,)
    assert conn.execute("select count(*) from clip_candidates where project_id=%s and not analysis_evidence ? 'origin'",
                        (second,)).fetchone() == (2,)


def test_expired_wait_with_no_transcript_window_reports_no_highlights(conn, deps):
    uid, sid, project = _setup(conn)
    deps["storage"].get_bytes.return_value = json.dumps({**TRANSCRIPT, 'words': TRANSCRIPT['words'][:4]}).encode()
    deps["call"] = lambda *_: '{"candidates":[]}'
    job = _job(conn, sid, project, uid)
    with pytest.raises(JobDeferred):
        handle_analyze(conn, job, **deps)
    conn.execute("update analysis_provider_runs set cutoff_at=clock_timestamp()")
    with pytest.raises(JobError, match="no usable clip window") as error:
        handle_analyze(conn, _resume_analysis(conn, job, 'no-highlights'), **deps)
    assert error.value.terminal and error.value.code == 'NO_HIGHLIGHTS'
    assert conn.execute("select count(*) from clip_candidates").fetchone() == (0,)


def test_provider_window_reserves_time_to_publish_before_job_deadline(conn, deps):
    uid, sid, project = _setup(conn)
    job = _job(conn, sid, project, uid)
    deadline = conn.execute("""
        update jobs set worker_deadline_at=clock_timestamp() + interval '2 minutes'
        where id=%s returning worker_deadline_at
    """, (job.id,)).fetchone()[0]
    conn.commit()
    deps["call"] = lambda *_: '{"candidates":[]}'
    with pytest.raises(JobDeferred):
        handle_analyze(conn, replace(job, deadline_at=deadline), **deps)
    cutoff = conn.execute("select cutoff_at from analysis_provider_runs").fetchone()[0]
    assert cutoff == deadline - timedelta(seconds=PUBLISH_SECONDS)
