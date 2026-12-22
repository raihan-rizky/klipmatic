import json

from app.prompts.highlights_v2 import (
    MAX_TRANSCRIPT_BYTES,
    build_prompt,
    parse_candidates,
)
from app.providers.transcription import Word


def speech(seconds):
    return [Word('isi kalimat.' if index % 5 == 4 else 'isi kalimat', index, index + 0.4)
            for index in range(seconds)]


def proposal(prompt, start, end, title, score):
    blocks = prompt.blocks
    first = next(block for block in blocks if block.start <= start <= block.end)
    last = next(block for block in blocks if block.start <= end <= block.end)
    return {'start_block': first.id, 'end_block': last.id, 'start_sec': start, 'end_sec': end,
            'rubric': {'opening': score, 'context': score, 'payoff': score},
            'title': title, 'hook_text': 'Coba lihat hasilnya', 'reason': 'Menjelaskan hasil percobaan'}


def test_shortlist_discards_invalid_anchors_and_prefers_the_best_overlapping_cut():
    prompt = build_prompt(speech(200), 200)
    weak = proposal(prompt, 7, 39.3, 'Potongan awal', 0.52)
    strong = proposal(prompt, 10, 43.3, 'Potongan dengan hasil', 0.89)
    other = proposal(prompt, 64, 105.3, 'Penjelasan lain', 0.7)
    unknown = {**strong, 'start_block': 'b99999'}
    wrong_time = {**strong, 'start_sec': 55}
    oversized_integer = {**strong, 'start_sec': 10 ** 400}
    malformed = {**strong, 'rubric': {'opening': 0.9, 'context': None, 'payoff': 0.7}}
    candidates = parse_candidates(json.dumps([weak, other, unknown, wrong_time, malformed, oversized_integer, strong]),
                                  200, prompt)
    assert [candidate.title for candidate in candidates] == [strong['title'], other['title']]
    assert (candidates[0].start_sec, candidates[0].end_sec) == (10, 44.4)
    assert candidates[0].score == 0.89


def test_prompt_keeps_the_full_transcript_or_distributes_bounded_excerpts_to_the_end():
    short = build_prompt(speech(110), 110)
    assert len(short.shown) == len(short.blocks)
    long_words = speech(10_000)
    long_words[-1] = Word('MOMEN_PENUTUP_UNIK', 9_999, 9_999.4)
    long = build_prompt(long_words, 10_000)
    transcript = long.text.split('Transkrip:\n', 1)[1]
    assert len(transcript.encode('utf-8')) <= MAX_TRANSCRIPT_BYTES
    assert transcript.startswith('[b1 0.000')
    assert 'MOMEN_PENUTUP_UNIK' in transcript
    assert {int(long.blocks[index].start // 2_000) for index in long.shown} == set(range(5))
    late = proposal(long, 9_930, 9_984.3, 'Momen akhir', 0.9)
    across_gap = proposal(long, 2, 9_984.3, 'Rentang terputus', 1)
    result = parse_candidates(json.dumps({'candidates': [late, across_gap]}), 10_000, long)
    assert len(result) == 1 and result[0].start_sec >= 9_900


def test_shortlist_is_stable_and_capped_at_ten_even_if_the_model_returns_more():
    prompt = build_prompt(speech(600), 600)
    items = [proposal(prompt, 40 * index, 40 * index + 34.3, f'Momen {index}', 0.8) for index in range(13)]
    forward = parse_candidates(json.dumps(items), 600, prompt)
    backward = parse_candidates(json.dumps(items[::-1]), 600, prompt)
    assert forward == backward
    assert [item.start_sec for item in forward] == [40 * index for index in range(10)]


def test_a_70_percent_overlap_with_the_shorter_range_is_a_duplicate():
    prompt = build_prompt(speech(200), 200)
    items = [{'start_sec': start, 'end_sec': end, 'score': score, 'title': title, 'hook_text': title}
             for start, end, score, title in ((9, 39, .7, 'Sama'), (0, 30, .8, 'Pertama'),
                                              (9.1, 40, .9, 'Berbeda'))]
    separate = parse_candidates(json.dumps([items[1], items[2]]), 200, prompt)
    duplicate = parse_candidates(json.dumps(items[:2]), 200, prompt)
    assert [candidate.title for candidate in separate] == ['Berbeda', 'Pertama']
    assert [candidate.title for candidate in duplicate] == ['Pertama']
