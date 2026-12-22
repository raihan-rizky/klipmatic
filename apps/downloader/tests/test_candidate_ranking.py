import json
import shutil
import subprocess
from unittest.mock import MagicMock

import pytest

from app.candidate_ranking import apply_media_evidence, collect_media_evidence
from app.handlers.analyze import handle_analyze
from app.job_execution import lock_project_attempt
from app.pipeline_queue import finish_pipeline_job
from app.queue import claim_job
from tests.pipeline_fakes import claimed_job
from tests.test_analyze_handler import KEY, TRANSCRIPT, _job, _setup


def media(*, gaps=False, video=True):
    measured = {'version': 1, 'audio': {'leadingSilenceSec': 4 if gaps else 0,
                                       'trailingSilenceSec': 0,
                                       'silenceRatio': 0.6 if gaps else 0,
                                       'rmsSpreadDb': 14 if not gaps else 0}}
    if video:
        measured['video'] = {'shotChanges': 0, 'shotChangeTimesSec': []}
    return measured


@pytest.fixture
def ranked(conn, monkeypatch):
    owner, source, project = _setup(conn)
    conn.execute("update generation_policy set settings=jsonb_set(settings,'{warmup}','4')")
    conn.commit()
    output = [{'start_sec': index * 46, 'end_sec': index * 46 + 40,
               'title': f'Klip {index}', 'hook_text': 'Hook', 'reason': 'Alasan', 'score': score}
              for index, score in enumerate((0.82, 0.80, 0.60, 0.595))]
    monkeypatch.setattr('app.handlers.analyze.nebius_key_from_env', lambda: KEY)
    monkeypatch.setattr('app.handlers.analyze.nine_router_key_from_env', lambda: None)
    storage = MagicMock()
    storage.get_bytes.return_value = json.dumps(TRANSCRIPT).encode()
    handle_analyze(conn, _job(conn, source, project, owner), storage=storage,
                   call=lambda *_: json.dumps({'candidates': output}))
    return owner, source, project


def candidates(conn, project):
    return conn.execute('''select id, title, start_sec, end_sec, score, base_score, analysis_evidence
        from clip_candidates where project_id=%s order by start_sec''', (project,)).fetchall()


def publish(conn, source, job, evidence):
    lock_project_attempt(conn, job, source_id=source)
    apply_media_evidence(conn, job, job.payload['candidate_id'], evidence)
    finish_pipeline_job(conn, job)


def test_media_refines_one_fixed_cohort_without_touching_ranges_or_outside_scores(conn, ranked):
    owner, source, project = ranked
    baseline = candidates(conn, project)
    assert ['warmComparison' in row[-1] for row in baseline] == [True, True, True, False]
    titles = {str(row[0]): row[1] for row in baseline}
    observed = 0
    for _ in range(4):
        job = claim_job(conn, 'media-worker', ('render_candidate_preview',))
        title = titles[job.payload['candidate_id']]
        publish(conn, source, job, media(gaps=title == 'Klip 0'))
        observed += int(job.payload['warm_analysis'])
        if observed < 3:
            assert [row[4] for row in candidates(conn, project)] == [row[4] for row in baseline]

    final = candidates(conn, project)
    assert [row[:4] for row in final] == [row[:4] for row in baseline]
    assert [row[5] for row in final] == [row[5] for row in baseline]
    assert [float(row[4]) for row in final] == [0.82, 0.84, 0.60, 0.595]
    assert 0 < final[1][-1]['refinement']['adjustment'] <= 0.05
    assert 'refinement' not in final[3][-1]
    assert final[3][-1]['media']['video']['shotChanges'] == 0

    requested = claimed_job(conn, 'render_candidate_preview', {'source_id': source, 'candidate_id': str(final[0][0])},
                            project_id=project, user_id=owner)
    publish(conn, source, requested, media())
    assert [row[4] for row in candidates(conn, project)] == [row[4] for row in final]


@pytest.mark.parametrize('failure', ['late', 'missing', 'on_demand'])
def test_partial_late_or_requested_only_media_cannot_refine_published_scores(conn, ranked, failure):
    _, source, project = ranked
    baseline = candidates(conn, project)
    first = str(baseline[0][0])
    if failure == 'late':
        conn.execute("update clip_candidates set created_at=clock_timestamp()-interval '181 seconds' where project_id=%s",
                     (project,))
    if failure == 'on_demand':
        conn.execute("update jobs set payload=payload-'warm_analysis' where payload->>'candidate_id'=%s", (first,))
    conn.commit()
    for _ in range(4):
        job = claim_job(conn, 'media-worker', ('render_candidate_preview',))
        weak = job.payload['candidate_id'] == first
        publish(conn, source, job, media(gaps=weak, video=not (failure == 'missing' and weak)))
    final = candidates(conn, project)
    assert [row[4] for row in final] == [row[4] for row in baseline]
    assert all('media' in row[-1] and 'refinement' not in row[-1] for row in final)


@pytest.mark.skipif(shutil.which('ffmpeg') is None, reason='FFmpeg is unavailable')
def test_ffmpeg_measures_edge_silence_and_keeps_sampled_zero_cuts(tmp_path):
    sample = tmp_path / 'silence.wav'
    sound = r'aevalsrc=if(between(t\,1\,4)\,0.125*sin(440*2*PI*t)\,0):s=16000:d=5'
    subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', sound, str(sample)],
                   check=True, timeout=15)
    measured = collect_media_evidence(sample, 5.0, ())
    assert measured['video'] == {'shotChanges': 0, 'shotChangeTimesSec': []}
    assert measured['audio']['leadingSilenceSec'] == pytest.approx(1, abs=0.05)
    assert measured['audio']['trailingSilenceSec'] == pytest.approx(1, abs=0.05)
    assert measured['audio']['silenceRatio'] == pytest.approx(0.4, abs=0.01)
    assert measured['audio']['rmsSpreadDb'] < 1
    assert collect_media_evidence(sample, 8.0, None) == {'version': 1}
