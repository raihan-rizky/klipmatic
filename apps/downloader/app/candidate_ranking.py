from __future__ import annotations

import logging
import math
import os
import re
import subprocess
from pathlib import Path

import psycopg
from psycopg.types.json import Jsonb

from app.errors import JobError
from app.prompts.highlights_v1 import MAX_CLIP_SEC
from app.queue import Job
from app.source_provider import direct_env
from app.subprocesses import run_command

log = logging.getLogger(__name__)

MEDIA_RANKING_VERSION = 1
MAX_COMPARISON_SIZE = 3
COMPARISON_SECONDS = 180
MAX_ADJUSTMENT = 0.05

_SILENCE = re.compile(r'silence_(start|end):\s*(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)')
_RMS = re.compile(r'^lavfi\.astats\.Overall\.RMS_level=(-?\d+(?:\.\d+)?)$', re.MULTILINE)
_AUDIO_END = re.compile(r'^out_time_us=(\d+)$', re.MULTILINE)


def _measure_audio(path: Path, duration_sec: float, *, session=None) -> dict[str, float] | None:
    filters = ('aformat=sample_rates=16000:channel_layouts=mono,asetnsamples=n=8000:p=0,'
               'silencedetect=noise=-45dB:d=0.45,'
               'astats=metadata=1:reset=1:measure_perchannel=none:measure_overall=RMS_level,'
               'ametadata=mode=print:key=lavfi.astats.Overall.RMS_level:file=-')
    scan = run_command(
        ['ffmpeg', '-hide_banner', '-nostdin', '-nostats', '-filter_threads', '1',
         '-t', f'{duration_sec:.3f}', '-i', str(path), '-map', '0:a:0', '-vn',
         '-af', filters, '-progress', 'pipe:1', '-f', 'null', '-'],
        tool='ffmpeg', operation='candidate_audio_evidence', timeout_sec=20,
        session=session, env=direct_env(os.environ),
    )
    decoded_sec = max((int(value) / 1_000_000 for value in _AUDIO_END.findall(scan.stdout)), default=0)
    if scan.returncode or decoded_sec < duration_sec - 0.5:
        return None

    intervals = []
    start = None
    for kind, raw in _SILENCE.findall(scan.stderr):
        time = max(0.0, min(float(raw), duration_sec))
        if kind == 'start':
            start = time
        elif start is not None and time > start:
            intervals.append((start, time))
            start = None
    if start is not None and start < duration_sec:
        intervals.append((start, duration_sec))

    leading = intervals[0][1] if intervals and intervals[0][0] <= 0.02 else 0.0
    trailing = duration_sec - intervals[-1][0] if intervals and intervals[-1][1] >= duration_sec - 0.02 else 0.0
    silence = min(1.0, sum(end - start for start, end in intervals) / duration_sec)
    audio = {'leadingSilenceSec': round(leading, 3), 'trailingSilenceSec': round(trailing, 3),
             'silenceRatio': round(silence, 3)}
    levels = sorted(level for raw in _RMS.findall(scan.stdout) if (level := float(raw)) > -45)
    if levels:
        last = len(levels) - 1
        audio['rmsSpreadDb'] = round(levels[round(last * 0.9)] - levels[round(last * 0.1)], 2)
    return audio


def collect_media_evidence(path: Path, duration_sec: float, shot_changes: tuple[float, ...] | None,
                           *, session=None) -> dict:
    """Read a verified local range. An empty cut list means the sampled shot was continuous."""
    evidence: dict = {'version': MEDIA_RANKING_VERSION}
    duration_sec = round(float(duration_sec), 3)
    if not math.isfinite(duration_sec) or not 0 < duration_sec <= MAX_CLIP_SEC:
        return evidence
    if shot_changes is not None:
        milliseconds = {round(time, 3) for time in shot_changes if math.isfinite(time)}
        cuts = sorted(time for time in milliseconds if 0 < time < duration_sec)
        evidence['video'] = {'shotChanges': len(cuts), 'shotChangeTimesSec': cuts}
    try:
        audio = _measure_audio(path, duration_sec, session=session)
    except (JobError, OSError, subprocess.SubprocessError) as error:
        log.warning('Candidate audio measurement failed (%s).', type(error).__name__)
    else:
        if audio is not None:
            evidence['audio'] = audio
    return evidence


def _unit(value: float) -> float:
    return min(1.0, max(0.0, value))


def _media_quality(media: dict, duration_sec: float) -> float:
    audio, video = media['audio'], media['video']
    edge_sec = max(audio['leadingSilenceSec'], audio['trailingSilenceSec'])
    cuts_per_sec = video['shotChanges'] / duration_sec
    return (-0.020 * _unit((edge_sec - 1) / 3)
            - 0.015 * _unit((audio['silenceRatio'] - 0.18) / 0.32)
            - 0.010 * _unit((cuts_per_sec - 0.25) / 0.25)
            + 0.005 * _unit(audio.get('rmsSpreadDb', 0) / 14))


def apply_media_evidence(conn: psycopg.Connection, job: Job, candidate_id: str, evidence: dict) -> None:
    """Publish under the caller's project lock and the verified range fence."""
    signals = {key: evidence[key] for key in ('audio', 'video') if key in evidence}
    if not signals:
        return

    row = conn.execute('''select llm_run_id, end_sec - start_sec, analysis_evidence,
          created_at + %s * interval '1 second' as deadline
        from clip_candidates where id=%s and project_id=%s''',
        (COMPARISON_SECONDS, candidate_id, job.project_id)).fetchone()
    if row is None:
        return
    run_id, duration_sec, analysis, deadline = row
    analysis['version'] = MEDIA_RANKING_VERSION
    analysis['media'] = {**analysis.get('media', {}), 'version': MEDIA_RANKING_VERSION, **signals}
    comparison = analysis.get('warmComparison')
    may_refine = (job.type == 'render_candidate_preview' and job.payload.get('warm_analysis') is True
                  and comparison and comparison['version'] == MEDIA_RANKING_VERSION
                  and 2 <= comparison['size'] <= MAX_COMPARISON_SIZE and 'refinement' not in analysis
                  and len(signals) == 2)
    if may_refine:
        comparison.setdefault('quality', _media_quality(signals, float(duration_sec)))
    conn.execute('update clip_candidates set analysis_evidence=%s where id=%s and project_id=%s',
                 (Jsonb(analysis), candidate_id, job.project_id))
    if not may_refine:
        return

    cohort = conn.execute('''select id,base_score,analysis_evidence from clip_candidates
        where project_id=%s and llm_run_id=%s and analysis_evidence ? 'warmComparison'
          and %s > statement_timestamp()''', (job.project_id, run_id, deadline)).fetchall()
    if len(cohort) != comparison['size'] or any(
        base is None or 'quality' not in item['warmComparison'] or 'refinement' in item
        for _, base, item in cohort
    ):
        return

    weakest = min(item['warmComparison']['quality'] for _, _, item in cohort)
    updates = []
    for cid, base, item in cohort:
        quality = item['warmComparison']['quality']
        close = any(other != cid and abs(float(base - other_base)) <= MAX_ADJUSTMENT
                    for other, other_base, _ in cohort)
        # Bonuses preserve the order against candidates outside the warm group.
        bonus = min(MAX_ADJUSTMENT, quality - weakest) if close else 0.0
        score = round(min(1.0, float(base) + bonus), 3)
        refinement = {'version': MEDIA_RANKING_VERSION, 'adjustment': round(score - float(base), 3),
                      'coverage': ['audio', 'video']}
        updates.append({'id': str(cid), 'score': score, 'refinement': refinement})

    conn.execute('''update clip_candidates c set score=changes.score,
          analysis_evidence=c.analysis_evidence || jsonb_build_object('refinement',changes.refinement)
        from jsonb_to_recordset(%s) as changes(id uuid, score numeric, refinement jsonb)
        where c.id=changes.id and c.project_id=%s and %s > statement_timestamp()''',
        (Jsonb(updates), job.project_id, deadline))
