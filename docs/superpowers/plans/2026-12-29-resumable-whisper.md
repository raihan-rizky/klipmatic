# Resumable Whisper Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Resume long local transcriptions on `pos-vps` from completed audio windows after worker loss.

**Architecture:** Add worker-only run and window records to the existing PostgreSQL database. Attach the records to the deployed Whisper window iterator inside the existing local slot, preserving the resolved model choice through retries. The handler publishes one validated transcript and its existing `analyze` continuation in the same transaction as checkpoint cleanup.

**Tech Stack:** Python 3.11+, psycopg, PostgreSQL, PyAV, faster-whisper, and pytest.

**Spec:** [Resumable Whisper on the current VPS](../specs/2026-12-29-resumable-whisper-design.md).

## Global Constraints

- Work from deployed revision `e9876b2e46711fa60c918d7ec43803482281d57e` in a dedicated local worktree on branch `codex/resumable-whisper`. Copy this plan into the worktree and bring the approved spec from local commit `be1483d`. Start with the `superpowers:using-git-worktrees` skill, refresh GitNexus in that checkout, and inspect affected symbols with `context` and `impact`. Confirm graph gaps against the source.
- Use the existing `2 GiB` worker limit on the two-vCPU VPS, one local Whisper slot, one model loaded at a time, and the deployed 16 kHz decoder with 180-second windows and up to two seconds of context per edge.
- Select checkpointing only for the full-source local `transcribe` job with `duration_sec > 180`, after complete transcript reuse. Preserve the caption/cache branch, hosted adapter, optional clip refinement, media limits, duration-aware deadline, and `base`/INT8/beam 1 defaults.
- Persist only window results and run metadata. Keep words private and use the current job/project fence, temporary audio file, transcript storage key, and continuation transaction.
- Use a disposable loopback PostgreSQL database in `TEST_DATABASE_URL`. The existing Python fixture drops and rebuilds schemas. Run the test commands from `apps/downloader` with `uv run --locked`.
- Qualify in a disposable environment. Production rollout, push, and E2E runs require a separate explicit request.

## Review Focus

- A window that decoded successfully and contains silence advances durable progress and is skipped on retry. Task 1 checks the saved row, and Task 2 checks inference calls.
- A word in an overlap appears in the same position and only once after resuming. The final window can be shorter than 180 seconds. Task 2 compares the full result to an uninterrupted pass.
- A worker can die after selecting `tiny` and before its first checkpoint. A later lost attempt can also leave some `tiny` windows on disk. Task 3 exercises both interruptions.
- A job can lose its claim or have its source audio replaced during inference. Task 1 checks compatible checkpoints, and Task 3 checks the claim and audio revision again at final publication.
- Upload failure, a lost commit acknowledgement, and maintenance while a retry is queued must leave the correct durable state. Task 1 checks expiry, and Task 3 checks publication and exactly one continuation.

---

### Task 1: Private checkpoint persistence and expiry

**Files**
- Create `packages/db/migrations/0032_transcription_checkpoints.sql`, `apps/downloader/app/transcription_checkpoints.py`, and `apps/downloader/tests/test_transcription_checkpoints.py`.
- Modify `packages/db/migrate.sh`, `apps/downloader/app/providers/transcription.py` for `WhisperWindowResult`, and the hourly maintenance call in `apps/downloader/app/worker.py`.

**Interfaces**
- Consumes `lock_project_attempt(conn, job, source_id=...)`, `pipeline_progress(conn, job, progress)`, `Word`, and the existing job retry payload and source authorization.
- Produces immutable `WhisperWindowResult(words: tuple[Word, ...], text: str, language: str | None)`.
- Produces `TranscriptionCheckpoints.open(conn, job, source_id, audio_digest, duration_sec, profile_key, *, primary_artifact_id, fallback_artifact_id) -> TranscriptionCheckpoints` with `active_profile` equal to `'primary'` or `'fallback'`, `select_fallback(artifact_id)`, `restore(ordinal, start_sample, end_sample) -> WhisperWindowResult | None`, `save(ordinal, start_sample, end_sample, result)`, and `close()`.
- Produces `delete_source_checkpoints(conn, project_id: str, source_id: str) -> None` inside the caller's fenced transaction and `reap_expired_transcription_checkpoints(conn, *, limit: int = 100) -> int` for hourly maintenance.

- [x] **Write the persistence regression tests.** Use `tests.pipeline_fakes.claimed_job` and the existing `conn`/`new_conn` helpers. Cover a silent first window, one duplicate write, a replacement retry for the same project, another project sharing the source, a new digest or profile key, corrupted persisted timing, stale owners, and seven-day expiry. Simulate failure of the progress write and assert the uncommitted window is absent on a second connection. Keep a job queued for an expired run when testing that maintenance preserves active retry state. Check RLS and forced RLS on both tables with a role that lacks worker privileges. Pin the central assertions to the following behavior.

  ```python
  assert checkpoint.restore(0, 0, 2_880_000) == WhisperWindowResult((), "", None)
  assert saved_window_count == 1
  assert job_progress > 30
  assert other_project.restore(0, 0, 2_880_000) is None
  assert changed_input.restore(0, 0, 2_880_000) is None
  assert malformed_checkpoint is None
  assert remaining_runs == {recent_run_id, queued_retry_run_id}
  ```

- [x] **Run the persistence tests.** `uv run --locked pytest tests/test_transcription_checkpoints.py -q` should first fail because the persistence module or schema is missing.
- [x] **Add the schema.** Use `transcription_checkpoint_runs` with the unique identity `(project_id, source_id, audio_digest, duration_sec, profile_key)`, `active_profile`, its artifact ID, and `touched_at`. Use cascading project/source foreign keys and an expiry index. Key `transcription_checkpoint_windows` by `(run_id, profile, ordinal)` with cascading run deletion, source-sample bounds, and a JSONB `WhisperWindowResult`. Enable and force RLS with the production worker-only permissions.
- [x] **Register the production migration.** Add `0032_transcription_checkpoints` after the editor generation quality migration using `apply_if_missing` with `to_regclass('public.transcription_checkpoint_runs')`.
- [x] **Implement the checkpoint operations.** Open or touch the run under the current job/project fence and load its active profile's rows once. Recheck the fence and selected profile before a write. Validate restored payloads against the expected bounds, including finite ordered word times and midpoint ownership. Accept a successful silent result. A write replaces an invalid row at its exact key, advances progress, and commits through `pipeline_progress`. Advance progress on restored windows too, using `30 + floor(54 × min(covered_seconds / duration_sec, 1))`. Finish each transaction before returning to inference. Allow words in the deployed sub-second final padding only within source validation rules so final normalization still happens in the provider.
- [x] **Implement expiry.** In the current hourly maintenance block, use the seven-day cutoff on `touched_at`, select at most `limit` candidate runs, and obtain their project locks with `SKIP LOCKED`. Recheck expiry and queued/running `transcribe` jobs for the same project and source in the delete statement. Use a bounded transaction with project lock ordering consistent with resume and manual retry.
- [x] **Verify the store and expiry.** Run `uv run --locked pytest tests/test_transcription_checkpoints.py tests/test_reaper.py -q` against the disposable database. Expect the persistence/expiry suite and existing reaper checks to pass.
- [x] **Commit the task.** Commit the migration, registry, worker, persistence, and test changes by path as `feat(worker): persist local transcription checkpoints`.

### Task 2: Reuse the deployed Whisper window loop

**Files**
- Modify `apps/downloader/app/providers/local_transcription.py` and `apps/downloader/tests/test_transcription.py`.

**Interfaces**
- Consumes `WhisperWindowResult`, the checkpoint object's `restore` and `save` methods, `_audio_windows`, `_segment_words`, and `_load_model`.
- Produces `resolve_whisper_profile(env: Mapping[str, str], *, fallback: bool = False) -> WhisperProfile`. Its fields are the displayed model name, resolved artifact path and identity, effective device, compute type, language, beam size, VAD settings, fallback flag, and any recoverable artifact-resolution failure for that profile.
- Extends `transcribe_local(audio: Path, duration_sec: int, *, env=None, model=None, fallback: bool = False, profile: WhisperProfile | None = None, checkpoints: TranscriptionCheckpoints | None = None) -> TranscriptResult`. Existing callers can continue supplying just `env`, `model`, and `fallback`.

- [x] **Add the interrupted/resumed window tests.** Reuse `_write_audio` and the fake model from `test_local_transcription_bounds_input_and_keeps_source_word_times`. With 4-second test windows, 1-second overlap, and 9 seconds of input, make the fake model produce a silent middle window in one case and boundary words in another. Interrupt after persisting a prefix and simulate resuming from it. Verify a short last window and compare the entire resumed result with the uninterrupted result.

  ```python
  assert resume_inference_ordinals == [2]
  assert resumed.words == uninterrupted.words
  assert resumed.text == uninterrupted.text
  assert resumed.language == uninterrupted.language
  assert completed_window_bounds == [(0, 64_000), (64_000, 128_000), (128_000, 144_000)]
  ```

- [x] **Run the window test before implementation.** `uv run --locked pytest tests/test_transcription.py -k 'checkpoint or bounds_input' -q`. The existing window test should pass and the new test should fail on the unsupported checkpoint API.
- [x] **Resolve profiles without loading weights.** Parse settings with the existing local configuration helpers. Use the resolved local faster-whisper snapshot and revision for named models, the pinned artifact identity for the bundled fallback, and a hash of the model files for custom paths. Compute a custom fingerprint once per resolution by streaming the files. Represent a recoverable artifact-resolution error as an unavailable profile and pass the exception to the existing model-failure handling when that profile is used. Load only the selected profile's resolved path. Use the existing `model` injection and legacy call path for tests that exercise decoding without an artifact.
- [x] **Extend the window loop.** Keep the iterator, PCM samples, midpoint decision, and existing final sorting. On each ordinal, compute integral start/end samples from the iterator. Read the checkpoint, or completely consume the model's segment iterator and then save its owned words, text, and detected language before proceeding. Reuse restored records, including silent records, in the existing text and timing assembly. Propagate errors that happen before an inference iterator finishes, and preserve fractional-end normalization in `transcription.py`.
- [x] **Verify the window loop.** `uv run --locked pytest tests/test_transcription.py -q` should pass the resume, boundary, model settings, and legacy provider tests.
- [x] **Commit the task.** Commit the provider and focused tests by path as `feat(worker): reuse completed Whisper windows`.

### Task 3: Resume through the normal job entry point

**Files**
- Modify `apps/downloader/app/handlers/transcribe.py`, `apps/downloader/app/providers/transcription.py`, and `apps/downloader/tests/test_transcribe_handler.py`.

**Interfaces**
- Consumes the existing `handle_transcribe` signature, production deadline and local slot, `resolve_whisper_profile`, and `TranscriptionCheckpoints` operations.
- Extends `transcribe(..., verified_audio_digest: str | None = None) -> TranscriptResult`. It chooses a checkpoint run under the existing local slot only for a qualifying full-source job. The handler supplies a verified stored digest where available. Compute the actual digest once for a legacy source in the checkpoint path when the source lacks a recorded digest.

- [x] **Add handler integration tests.** Run the real handler with the disposable database, existing fake storage, and fake model/decoder. Use a 425-second source with three windows. Interrupt after a successful checkpoint, then reclaim the same job or insert the existing `retry_of` replacement. Interrupt after selecting `tiny` and before any fallback window, and after its first fallback window. Test an upload failure after all windows have committed, then let the still-valid job finish on retry. Change the audio key or expected digest on the same source before publication and assert `transcript_count == analyze_continuation_count == 0` for that attempt. Retain the old fallback tests on a 180-second source so they exercise the short path with their existing fake transcriber.

  ```python
  assert resumed_primary_ordinals == [1, 2]
  assert after_fallback_selection_profiles == ["fallback"]
  assert resumed_fallback_ordinals == [1, 2]
  assert re_inferred_ordinals_after_upload_failure == []
  assert (saved_result["model"], saved_result["local_fallback"]) == ("tiny", True)
  assert (job_status, analyze_continuation_count, remaining_checkpoint_runs) == ("done", 1, 0)
  ```

- [x] **Run the handler regressions before implementation.** `uv run --locked pytest tests/test_transcribe_handler.py -k 'checkpoint or resum' -q`. Expect failed assertions because the handler starts the entire recording again.
- [x] **Route the long audio job through its active profile.** Use canonical JSON and SHA-256 for the fingerprint of the configured model sources, decoding settings, and versioned sample, window, overlap, and word ownership rules. Separately match the resolved artifact of the active profile so primary recovery cannot invalidate compatible fallback windows. Open or reuse the checkpoint run after acquiring the local slot. Reuse `_try_local_transcription` for model failures and final word normalization. Commit the fallback selection and release the failed model before loading fallback weights. Let stale claims, database errors, and storage errors reach the existing retry path. Close a run on the same terminal no-usable-transcript outcome after eligible profiles fail. Use the existing deadline and provider routes to determine available attempts.
- [x] **Publish and delete in one transaction.** After the final job/project fence, re-read the ready source row with `FOR SHARE` and compare its audio key and any recorded digest against the audio just transcribed. Raise a retryable `TRANSCRIBE_FAILED` if it changed. Store the transcript and delete that project's checkpoints for the source, then call `finish_pipeline_job` to commit once. Perform the same deletion on a validated complete cache hit. Exercise stale completion, failed database commit, and repeated acknowledgement using the existing handler tests. Assert zero transcript rows and zero `analyze` continuations after interruption.
- [x] **Verify the integrated worker.** `uv run --locked pytest tests/test_transcribe_handler.py tests/test_transcription.py tests/test_transcription_checkpoints.py tests/test_reaper.py -q`. Expect the clean/resumed equality and exactly-once tests to pass.
- [x] **Lint the affected modules.** Run `uv run --locked ruff check app/handlers/transcribe.py app/providers/local_transcription.py app/providers/transcription.py app/transcription_checkpoints.py app/worker.py tests/test_transcribe_handler.py tests/test_transcription.py tests/test_transcription_checkpoints.py`.
- [x] **Commit the task.** Commit the provider/handler and focused tests by path as `feat(worker): resume clip transcription across attempts`.

### Release qualification

- [ ] Compare deployed `e9876b2` and the completed branch against the same representative authorized Indonesian recordings in a disposable Linux environment capped at two vCPUs and 2 GiB. Use identical model and decode settings. Record elapsed and process CPU time, peak memory, scratch and checkpoint bytes, and interactive preview timing on the same competing workload. Simulate interruption after recorded windows and confirm the worker repeats at most the in-flight window's inference. Use the component tests as the deterministic acceptance check and record any resource or fixture constraints on the representative run.
- [x] Run the Windows-compatible Python queue and worker checks, `git diff --check`, and GitNexus `detect_changes --scope compare --base-ref e9876b2`. Check references, migration registration, and existing entry points with source search. The Linux-only PSS measurement remains open.

The capped Windows benchmark and the disposable PostgreSQL tests are complete. The Linux container and concurrent preview workload in the release checklist remain unverified. See the [benchmark results](../../research/2026-12-29-clip-analysis-benchmark.md).
