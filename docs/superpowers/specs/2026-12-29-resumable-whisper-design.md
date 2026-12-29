# Resumable Whisper on the current VPS

## Intent

When a long clip analysis uses local Whisper and its worker is interrupted, the next attempt should reuse the word timestamps it already produced. The user chose to fit this improvement on `pos-vps`. The first release focuses on recovery and bounded resource use. Clean-run speed is measured separately so we can tell whether a model change helps enough to justify it.

## What the VPS can support

The read-only SSH check at 13:31 UTC on December 29, 2026 found two vCPUs, 4 GiB of host RAM, a 2 GiB worker limit, and approximately 3.8 GiB of free disk. The host was 97–98% busy over three short samples, and the worker received 0.31–0.56 of a CPU core. Almost all host swap was allocated. The live worker ran `e9876b2` with Whisper `base`, CPU INT8, beam size 1, and three existing job lanes. The local Whisper slot permits one transcription at a time.

The 80-minute YouTube source from the benchmark received `WORKER_LOST` about 23m 32s after its first transcription claim, then started attempt two. Its job was still at 30% in the SSH snapshot. The worker cgroup reported zero OOM kills, and kernel events for the exit were unavailable. The process exit cause is unverified. [Production and local benchmark](../../research/2026-12-29-clip-analysis-benchmark.md).

## Approaches

| Approach | Trade-off |
| --- | --- |
| Persist finished audio windows in PostgreSQL on `pos-vps` | A retry skips completed inference. One record per window allows short, fenced writes and uses the current worker and database. A clean first pass still uses the shared CPU. |
| Change the local model or tune its CPU threads | This may shorten a clean pass on the current VPS. The `tiny` speedup came from synthetic English, so model selection needs a representative Indonesian comparison. A model change alone leaves the restart problem. |
| Move transcription to dedicated capacity | This can improve clean-run throughput and reduce CPU competition. It requires another machine or paid provider capacity. |

The user chose the current VPS. I propose the first approach with worker-only PostgreSQL records so a window and its progress can commit together. Each active local transcription loads one model and processes one audio stream in order. Apply checkpoints to full-source audio jobs longer than 180 seconds that reach local Whisper after existing caption and complete-transcript reuse. Publish one complete timed transcript for the existing `analyze` continuation.

## Audio windows and retries

1. Reuse the deployed 16 kHz streaming decoder, 180-second windows, and up to two seconds of context on each edge. Keep every word on the source timeline and assign it to the window containing its midpoint. A 4-hour source produces 80 owned windows. A middle window's float32 input is about 11.2 MiB, in addition to the model and existing decoder buffers. Stream each window from the existing temporary source file.
2. Verify stored audio with the existing digest check. Give each run a worker-only record scoped to the authorized project and source, verified audio digest and duration, configured model choices and inference settings, and versioned decoder and ownership rules. Save the active profile's resolved artifact separately using the cached snapshot revision or a fingerprint of the packaged or custom model. A retry checks the artifact that produced the saved words. A transient lookup failure for the unused model leaves compatible windows available. Store each window under its run, effective profile, and ordinal. A changed audio input, configuration, or active artifact starts a fresh run.
3. Store each finished window's owned timestamps, text, source bounds, and language information. A silent window has a completed record with an empty word list after a successful decode and inference. A retry reads and validates compatible records, skips Whisper inference for those windows, and recomputes absent or invalid ones. It may stream over cached audio to keep the same sample boundaries. Both an automatic reclaim and a replacement job created by the existing retry action can reuse the same authorized project checkpoints.
4. Require the current job claim and project ownership for each checkpoint and progress write. Finish the transaction before the next inference call. Derive progress from the duration covered by durable windows for the active profile, including silent windows and windows reused on retry. Advance the existing 30–85% transcription span as those windows finish. Use the established local slot, attempt budget, and duration-aware deadline.
5. On a recoverable model failure, record the existing smaller-model fallback as the active profile before starting its first window. An interruption during fallback resumes that profile on the next compatible attempt, even if the worker stopped before its first fallback checkpoint. A terminal transcription result after the eligible profiles fail closes the run so a deliberate later retry can start with the primary again. Keep the run open on worker loss or a transient persistence failure.
6. Assemble source-ordered words from one profile after every decoded window has a record, including silent windows. Validate the complete transcript through the existing timing and speech checks. Upload the transcript through the existing private storage path, then publish the database result, complete the job, and enqueue one `analyze` job in the existing transaction. Checkpoint records stay available if upload or publication needs a retry.

## Checkpoint lifetime

Grant checkpoint access through the existing worker database boundary and verify project ownership and current source before reading or writing. Expose only the existing phase and numeric progress publicly. Store a single record per window per profile. Delete the project's checkpoints for that source when a complete transcript is committed, and cascade project deletion. Remove abandoned runs in bounded batches through existing worker housekeeping after seven days of inactivity, matching the temporary source segment retention period. Protect runs while that project and source have queued or running transcription. Use the existing transcript cache key for published results.

## Release baseline and verification

Build the worker change from `origin/main`, currently the deployed `e9876b2` revision, in a separate local checkout. The shared editor branch has a different migration history and its Whisper path passes the whole file to the model. The production lineage already has the streaming window decoder and duration-aware transcription deadline. Add the checkpoint schema as a new migration on that lineage and qualify the matching worker in staging. Use the standard worker drain on an authorized rollout so one worker generation owns the local slot. [Production window decoder](https://github.com/raihan-rizky/klipmatic/blob/e9876b2e46711fa60c918d7ec43803482281d57e/apps/downloader/app/providers/local_transcription.py), [production deadline migration](https://github.com/raihan-rizky/klipmatic/blob/e9876b2e46711fa60c918d7ec43803482281d57e/packages/db/migrations/0027_transcription_deadline.sql).

- In an isolated database with fake Whisper and storage, interrupt after several committed windows. Verify that reclaim and the existing manual retry reprocess only missing windows. Interrupt between choosing the fallback and saving its first window, and again after saving some fallback windows. Check silent windows, duplicate or invalid rows, changed audio and model settings, stale claims, and exactly one continuation after a successful publish.
- Compare timed words from uninterrupted and resumed runs on the same fixture, including speech across every boundary. Verify equivalent timed text with monotonic timestamps, single ownership of boundary words, and a record for every decoded window before highlight selection. Silent windows count as covered.
- Replay representative long Indonesian recordings in a disposable environment limited to two vCPUs and 2 GiB of worker memory. Compare clean and interrupted elapsed time, process CPU, peak memory, scratch and checkpoint bytes, and concurrent preview latency against the deployed baseline. Hold the model and decoding settings steady for the checkpoint comparison. Compare `tiny` separately for transcription and timing quality before proposing any default change.

Success means a recovered run reuses all compatible durable windows, repeating inference only for the window interrupted before it committed. It still reads and verifies its audio. The clean run should stay within the current worker limit and show comparable wall time and preview queue behavior in the same fixture workload.
