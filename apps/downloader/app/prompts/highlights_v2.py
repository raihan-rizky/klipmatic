from __future__ import annotations

import json
import logging
import math
from bisect import bisect_left
from dataclasses import dataclass

from app.errors import JobError
from app.prompts.highlights_v1 import (
    MAX_CLIP_SEC,
    MIN_CLIP_SEC,
    _as_float,
    _as_items,
    _extract_json,
    _normalize_score,
)
from app.prompts.highlights_v1 import (
    Candidate as LegacyCandidate,
)
from app.prompts.highlights_v1 import (
    parse_candidates as parse_legacy_candidates,
)
from app.providers.transcription import Word

log = logging.getLogger(__name__)

PROMPT_VERSION = 'highlights_v2'
SCORING_VERSION = 1
MAX_CANDIDATES = 10
MAX_TRANSCRIPT_BYTES = 36_000
_RUBRIC = {'opening': 0.35, 'context': 0.30, 'payoff': 0.35}
_EXCERPT_BREAK = '\n[bagian transkrip dilewati]\n'


@dataclass(frozen=True)
class SpeechBlock:
    id: str
    words: tuple[Word, ...]
    natural_start: bool
    natural_end: bool

    @property
    def start(self) -> float:
        return self.words[0].start

    @property
    def end(self) -> float:
        return max(word.end for word in self.words)


@dataclass(frozen=True)
class ShortlistPrompt:
    text: str
    blocks: tuple[SpeechBlock, ...]
    shown: frozenset[int]


@dataclass(frozen=True)
class Candidate(LegacyCandidate):
    start_block: str | None = None
    end_block: str | None = None
    rubric: dict[str, float] | None = None


def _speech_blocks(words: list[Word], duration_sec: int) -> tuple[SpeechBlock, ...]:
    valid = [Word(word.text.strip(), word.start, min(word.end, duration_sec)) for word in words
             if word.text.strip() and math.isfinite(word.start) and math.isfinite(word.end)
             and 0 <= word.start < min(word.end, duration_sec)]
    valid.sort(key=lambda word: word.start)
    blocks = []
    pending: list[Word] = []
    text_length = 0
    natural_start = True
    for index, word in enumerate(valid):
        pending.append(word)
        text_length += len(word.text) + 1
        natural_end = (index == len(valid) - 1
                       or valid[index + 1].start - word.end >= 0.75
                       or word.text.rstrip("\"'”’)]").endswith(('.', '!', '?', '…')))
        if natural_end or word.end - pending[0].start >= 10 or len(pending) >= 36 or text_length >= 400:
            blocks.append(SpeechBlock(f'b{len(blocks) + 1}', tuple(pending), natural_start, natural_end))
            pending.clear()
            text_length = 0
            natural_start = natural_end
    return tuple(blocks)


def _choose_excerpts(blocks: tuple[SpeechBlock, ...], lines: list[str]) -> frozenset[int]:
    sizes = [len(line.encode('utf-8')) + 1 for line in lines]
    total = sum(sizes)
    if total <= MAX_TRANSCRIPT_BYTES:
        return frozenset(range(len(lines)))

    starts = [block.start for block in blocks]
    span = max(1.0, blocks[-1].end - blocks[0].start)
    estimated_window_size = max(2_300, total / span * 125)
    count = min(15, max(2, int(MAX_TRANSCRIPT_BYTES / estimated_window_size)))
    window_bytes = MAX_TRANSCRIPT_BYTES // count - len(_EXCERPT_BREAK.encode('utf-8'))
    visible: set[int] = set()
    for index in range(count):
        center = starts[0] + (starts[-1] - starts[0]) * index / (count - 1)
        right = bisect_left(starts, center)
        left = right - 1
        remaining = window_bytes
        while left >= 0 or right < len(lines):
            from_left = right == len(lines) or (left >= 0 and center - starts[left] < starts[right] - center)
            selected = left if from_left else right
            if sizes[selected] > remaining:
                break
            visible.add(selected)
            remaining -= sizes[selected]
            if from_left:
                left -= 1
            else:
                right += 1
    return frozenset(visible)


def build_prompt(words: list[Word], duration_sec: int) -> ShortlistPrompt:
    blocks = _speech_blocks(words, duration_sec)
    lines = []
    for block in blocks:
        text = ' '.join(word.text for word in block.words)
        lines.append(f'[{block.id} {block.start:.3f}–{block.end:.3f} dtk] {text}')
    if len('\n'.join(lines).encode('utf-8')) > MAX_TRANSCRIPT_BYTES:
        lines = [line[:480].rstrip() + '…' if len(line.encode('utf-8')) > 2_000 else line for line in lines]
    shown = _choose_excerpts(blocks, lines)
    excerpts = []
    previous = -1
    for index in sorted(shown):
        if index != previous + 1:
            excerpts.append(_EXCERPT_BREAK.strip())
        excerpts.append(lines[index])
        previous = index

    transcript = '\n'.join(excerpts)
    return ShortlistPrompt(f'''Kamu menyunting video vertikal untuk penonton Indonesia.
Pilih sampai 14 momen berbeda dari transkrip video ini ({duration_sec} detik).
Setiap rentang berdurasi 30–90 detik. Baca blok sebelum dan sesudah momen untuk
mencari awal kalimat yang wajar dan memastikan penutupnya tuntas. Jangan memilih
rentang yang melewati bagian transkrip yang dilewati. Simpan satu versi terbaik
jika beberapa rentang berisi momen yang sama.

Nilai opening (pembuka menarik), context (dapat dipahami tanpa bagian lain),
dan payoff (cerita atau penjelasan tuntas) masing-masing dari 0 sampai 1.
Pakai ID blok untuk start_block dan end_block. Jika potongan dimulai atau berakhir
di dalam blok, isi start_sec atau end_sec dalam detik sesuai kata yang dipilih.
Judul, hook satu kalimat, dan alasan singkat yang menyebut kejadian atau gagasan
dalam klip ditulis dalam bahasa Indonesia yang alami.

Balas hanya dengan JSON mengikuti bentuk ini:
{{"candidates":[{{"start_block":"b1","end_block":"b6","start_sec":null,"end_sec":null,
"rubric":{{"opening":0.8,"context":0.9,"payoff":0.8}},"title":"...","hook_text":"...","reason":"..."}}]}}

Transkrip:
{transcript}''', blocks, shown)


def _anchored_time(value: object, block: SpeechBlock, *, start: bool) -> float | None:
    if value is None:
        return block.start if start else block.end
    time = _as_float(value)
    if isinstance(value, bool) or time is None or not block.start - 0.05 <= time <= block.end + 0.05:
        return None
    if start:
        return max((word.start for word in block.words if word.start <= time + 0.001), default=block.start)
    return min((word.end for word in block.words if word.end >= time - 0.001), default=block.end)


def _adjust_boundaries(start: float, end: float, blocks: tuple[SpeechBlock, ...]) -> tuple[float, float] | None:
    if end <= start or end - start > MAX_CLIP_SEC:
        return None
    starts = {start: 0}
    ends = {end: 0}
    for block in blocks:
        if block.natural_start and start - 3 <= block.start <= start:
            starts[block.start] = 1
        if block.natural_end and end <= block.end <= end + 3:
            ends[block.end] = 1

    choices = []
    for left, natural_start in starts.items():
        for right, natural_end in ends.items():
            left_ms = math.floor(left * 1_000 + 1e-7)
            right_ms = math.ceil(right * 1_000 - 1e-7)
            if MIN_CLIP_SEC * 1_000 <= right_ms - left_ms <= MAX_CLIP_SEC * 1_000:
                choices.append((-natural_start - natural_end, (start - left) + (right - end), left_ms, right_ms))
    if not choices:
        return None
    _, _, left, right = min(choices)
    return left / 1_000, right / 1_000


def _parse_proposal(item: dict, prompt: ShortlistPrompt, by_id: dict[str, int], duration_sec: int) -> Candidate | None:
    if 'start_block' not in item and 'end_block' not in item:
        try:
            candidate = parse_legacy_candidates(json.dumps([item]), duration_sec)[0]
        except JobError:
            return None
        overlapping = [index for index, block in enumerate(prompt.blocks)
                       if block.start < candidate.end_sec and block.end > candidate.start_sec]
        if overlapping and all(index in prompt.shown for index in overlapping):
            return Candidate(round(candidate.start_sec, 3), round(candidate.end_sec, 3), round(candidate.score, 3),
                             candidate.title, candidate.hook_text, candidate.reason)
        return None

    start_id, end_id = item.get('start_block'), item.get('end_block')
    if not isinstance(start_id, str) or not isinstance(end_id, str):
        return None
    first, last = by_id.get(start_id), by_id.get(end_id)
    if first is None or last is None or first > last or not all(index in prompt.shown for index in range(first, last + 1)):
        return None
    start = _anchored_time(item.get('start_sec'), prompt.blocks[first], start=True)
    end = _anchored_time(item.get('end_sec'), prompt.blocks[last], start=False)
    cut = None if start is None or end is None else _adjust_boundaries(start, end, prompt.blocks)
    title, hook, reason = (item.get(key) for key in ('title', 'hook_text', 'reason'))
    if cut is None or not all(isinstance(value, str) and value.strip() for value in (title, hook, reason)):
        return None

    rubric = None
    data = item.get('rubric')
    if isinstance(data, dict):
        rubric = {}
        for key in _RUBRIC:
            raw = data.get(key)
            value = _as_float(raw)
            if isinstance(raw, bool) or value is None or not 0 <= value <= 1:
                return None
            rubric[key] = value
        score = sum(rubric[key] * weight for key, weight in _RUBRIC.items())
    else:
        score = _normalize_score(item.get('score'))
    if score is None:
        return None

    return Candidate(*cut, round(score, 3), title.strip(), hook.strip(), reason.strip(), start_id, end_id, rubric)


def parse_candidates(raw: str, duration_sec: int, prompt: ShortlistPrompt) -> list[Candidate]:
    data = _extract_json(raw)
    items = [data] if isinstance(data, dict) and 'start_block' in data else _as_items(data)
    by_id = {block.id: index for index, block in enumerate(prompt.blocks)}
    proposals = []
    for item in items:
        if isinstance(item, dict):
            try:
                proposal = _parse_proposal(item, prompt, by_id, duration_sec)
            except OverflowError:
                continue
            if proposal is not None:
                proposals.append(proposal)
    if len(proposals) < len(items):
        log.warning('%d of %d clip proposals failed validation.', len(items) - len(proposals), len(items))
    if not proposals:
        raise JobError('LLM_BAD_OUTPUT', 'tidak ada kandidat yang lolos validasi', terminal=False)

    selected: list[Candidate] = []
    for proposal in sorted(proposals, key=lambda c: (-c.score, c.start_sec, c.end_sec, c.title, c.hook_text, c.reason or '')):
        if not any(_duplicates(proposal, other) for other in selected):
            selected.append(proposal)
        if len(selected) == MAX_CANDIDATES:
            break
    return selected


def _duplicates(left: Candidate, right: Candidate) -> bool:
    overlap = min(left.end_sec, right.end_sec) - max(left.start_sec, right.start_sec)
    shorter = min(left.end_sec - left.start_sec, right.end_sec - right.start_sec)
    return overlap + 1e-6 >= shorter * 0.70


def transcript_suggestions(blocks: tuple[SpeechBlock, ...]) -> list[Candidate]:
    options = []
    has_words = [any(char.isalnum() for word in block.words for char in word.text) for block in blocks]
    for index, first in enumerate(blocks):
        start_ms = math.floor(first.start * 1_000 + 1e-7)
        end = first.start
        contains_words = False
        best = None
        for last_index in range(index, len(blocks)):
            last = blocks[last_index]
            if last_index > index and last.start - end > 8:
                break
            end = max(end, last.end)
            end_ms = math.ceil(end * 1_000 - 1e-7)
            length_ms = end_ms - start_ms
            if length_ms > MAX_CLIP_SEC * 1_000:
                break
            contains_words = contains_words or has_words[last_index]
            if length_ms < MIN_CLIP_SEC * 1_000 or not contains_words:
                continue
            rank = (-int(first.natural_start) - int(last.natural_end), abs(length_ms - 45_000), start_ms)
            option = (rank, index, last_index, start_ms, end_ms)
            if best is None or option < best:
                best = option
        if best is not None:
            options.append(best)

    suggestions = []
    for _, first, last, start_ms, end_ms in sorted(options):
        start, end = start_ms / 1_000, end_ms / 1_000
        if any(start < c.end_sec and end > c.start_sec for c in suggestions):
            continue
        opening = ' '.join(word.text for index in range(first, last + 1) for word in blocks[index].words).split()
        suggestions.append(Candidate(start, end, 0.5, ' '.join(opening[:7])[:120], ' '.join(opening[:18])[:240],
                                     start_block=blocks[first].id, end_block=blocks[last].id))
        if len(suggestions) == MAX_CANDIDATES:
            break
    return suggestions
