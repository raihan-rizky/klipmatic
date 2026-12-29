# Klipmatic clip analysis benchmark

**CPU transcription was the longest stage before candidates appeared.** The two completed YouTube jobs that used local Whisper took 1h 26m and 5h 22m from transcription job creation to completion. Their final worker claims alone lasted 1h 26m and 2h 15m. On the four caption-backed projects, source ingest was the longest stage. Candidates appeared in 1m 51s to 6m 21s, with a 3m 10s median.

## Production timings

The primary sample covers the seven days ending December 29, 2026 at 13:06 UTC. It includes 10 production clipper projects linked to non-fixture sources and six projects with saved candidates. All ingest jobs in this sample used YouTube. The live worker was running `e9876b2`. The database history spans deployments. I used the current worker logs for the detailed ingest trace and the database for older jobs.

| Stage | Completed jobs | Median job wall time | Longest job wall time | Median from last claim to completion |
| --- | ---: | ---: | ---: | ---: |
| Source ingest | 7 | 4m 27s | 16m 49s | 2m 26s |
| Transcription with saved YouTube captions | 4 | 5.3s | 7.7s | 5.2s (3 jobs) |
| Transcription with local Whisper | 2 | 3h 24m | 5h 22m | 1h 51m |
| AI highlight selection and publication | 6 | 46s | 55s | 45s |
| Thumbnail batch | 5 | 12m 33s | 32m 48s | 2m 11s |
| Portrait preview | 13 | 11m 32s | 1h 27m | 5m 49s |
| Source segment for editing | 4 | 11m 24s | 1h 40m | 4m 39s |

Job wall time runs from `jobs.created_at` to `jobs.updated_at` on completed rows. It includes queue time, deferrals, and retries of the same job. I reconstructed the last claim from `worker_queue_ready_at` plus `worker_wait_ms`, then checked it against the saved deadline and the corresponding execution budget. The two estimates agreed within a second on the rows used for the last column. The final three rows describe media work after candidate publication. The database had no click-to-ready timestamps for this deployment.

Five of 12 ingest jobs ended in failure. The recorded reasons were four proxy failures and one rate-limit failure. Two transcription jobs ended with `WORKER_LOST`, and one transcription was still running at the snapshot. All six highlight jobs in the sample completed. Candidate latency starts at the first ingest job and ends at the earliest retained candidate timestamp for the same project.

The 30-day check covered 26 projects. The median successful ingest took 2m 59s across 15 jobs. The median successful highlight job took 28s across 11 jobs. The longest pre-publication **job record** was an older 9h 54m ingest on a caption-backed video. Its worker deadline was missing, so active processing time is unknown.

## What consumed the time

Ingest stores usable YouTube captions as a timed transcript, and the transcription handler can validate and reuse it. When ingest has to fall back to audio, the live worker transcribes the full recording using CPU Whisper `base`, INT8, and beam size 1. The worker's `TRANSCRIBE_PROVIDERS` setting was empty. The 113-minute source took 5h 22m in the transcription job, including 3h 6m before the final claim and 2h 15m after it. The 50-minute source took 17h 45m to publish candidates after two `WORKER_LOST` jobs. About 15h 12m elapsed between those failures and the creation of the next retry jobs. Its final transcription claim lasted 1h 26m. [Ingest handler](../../apps/downloader/app/handlers/ingest.py), [transcription handler](../../apps/downloader/app/handlers/transcribe.py), [provider routing](../../apps/downloader/app/providers/transcription.py).

During a separate 80-minute YouTube job, the caption fetch failed with a transport error. The worker checked for and downloaded the stored audio with about 2.7s of logged storage calls, then entered transcription. In three spot samples during that job, the two-vCPU host was 94–98% busy and the worker container received 0.26–0.39 CPU cores. Its cgroup reported zero CPU throttle time in those samples. This shows CPU contention during the observation. The older jobs lack equivalent host metrics.

The same 80-minute source spent 8m 2s in ingest across two attempts. The first attempt hit a browser navigation timeout after 70s of handler time. On the successful 378s claim, FFmpeg took 210s to convert the downloaded audio to Opus, about 56% of the claim. The two `yt-dlp` steps, metadata probe and media resolution, took 52s combined. The failed caption fetch took 11s, and the logged object-storage calls took 2.1s. The four caption-backed projects spent a median 2m 14s in ingest. [Audio processing order](../../apps/downloader/app/handlers/ingest.py), [FFmpeg conversion](../../apps/downloader/app/ffmpeg.py).

The median eligible queue wait on the final claim was 6m 31s across 13 successful portrait jobs. Seven waited at least five minutes, including two of the three jobs at interactive priority. Portrait jobs also took a median 5m 49s after the last claim, which includes segment transfer and processing. The thumbnail batch finished a median 2m 11s after the last claim, with 12m 33s of median job wall time. The checkout already boosts interactive requests and publishes a verified source segment before it renders the portrait. [Preview priority](../../apps/web/lib/candidatePreviewJobs.ts), [segment and portrait processing](../../apps/downloader/app/candidate_batch.py).

## Controlled local measurements

I ran the deployed transcription implementation from a Git archive on a Windows i5-6200U with two cores and four logical processors. The 144.3-second fixture contains 397 reference words spoken by two Windows English voices. Both models used the same mono Opus input, CPU INT8, beam size 1, a two-second voice activity detection threshold for silence, and word timestamps. Timings include loading the model from a local snapshot and generating all timed words. Each model ran three times, reversing the order from one pair to the next. Package versions were faster-whisper 1.2.1, CTranslate2 4.8.1 and PyAV 18.1.0.

| Whisper model | Three wall-time measurements | Median | Word edits on this fixture |
| --- | --- | ---: | ---: |
| `base` | 25.43s, 26.14s, 24.49s | 25.43s | 6 of 397 |
| `tiny` | 13.01s, 16.82s, 13.38s | 13.38s | 5 of 397 |

`tiny` used 47% less wall time on this fixture, a **1.90× speedup**. Both models passed the project's word-timing validator on every run. One run per model on checkout `eadecc6` gave 21.95s for `base` and 12.30s for `tiny`, with the same word edit counts. Accuracy on conversational Indonesian, noisy recordings, and production-length files still needs a representative benchmark. The deployed code transcribes in 180-second windows and saves the assembled transcript at the end. This fixture fits inside a single window. [Local transcription](../../apps/downloader/app/providers/local_transcription.py).

### Whisper retry benchmark

I concatenated 35 Indonesian utterances from the FLEURS development split into 430.72 seconds of mono Opus, with 861 reference words. I ran the real transcription handler against disposable PostgreSQL and in-memory object storage on Windows. A Job Object capped worker memory at 2 GiB, and processor affinity limited it to two logical CPUs. The `base` runs used the same INT8 settings, beam size 1, and three audio windows. [Google FLEURS dataset](https://huggingface.co/datasets/google/fleurs).

| Run | Wall time | CPU time | Peak job memory | Inference start times |
| --- | ---: | ---: | ---: | --- |
| Deployed `base`, clean | 178.47s | 157.45s | 1,481.6 MiB | 0s, 180s, 360s |
| Checkpointed `base`, clean | 187.19s | 151.17s | 1,475.4 MiB | 0s, 180s, 360s |
| Checkpointed `base`, interrupted before saving the last window | 824.28s | 146.41s | 1,479.2 MiB | 0s, 180s, 360s |
| Checkpointed `base`, retry | 58.80s | 34.28s | 1,377.3 MiB | 360s |
| `tiny`, clean | 308.97s | 253.59s | 1,197.5 MiB | 0s, 180s, 360s |

The retry reused two committed windows with 12,737 bytes of measured JSONB payload and inferred the last 71 seconds of audio. It used 78% less CPU time than a full deployed pass. All three completed `base` runs produced byte-identical timed transcripts with 643 words and 61.09% word error on this fixture. Elapsed time varied widely on the shared machine. CPU time estimates the inference work saved. `tiny` used less memory and took more CPU time on this recording, with a word error rate of 73.98%. Keep `base` as the default pending a broader accuracy and speed comparison. [Checkpoint persistence](../../apps/downloader/app/transcription_checkpoints.py), [transcription handler](../../apps/downloader/app/handlers/transcribe.py).

The input occupied 1.24 MB in temporary storage. The benchmark measured worker-process memory on Windows. Linux container headroom, hour-long recordings, production object-storage latency, and concurrent preview traffic remain open for release qualification.

### Highlight selection microbenchmark

I also ran the checkout's prompt builder, candidate parser, and transcript-only suggestion generator 15 times on each of two synthetic transcripts. At 9,000 and 18,000 words, prompt construction took 57–78 ms, parsing ten candidates took 25–39 ms, and producing ten transcript-only suggestions took 58–101 ms. These timings cover Python work in memory and exclude database, storage, and provider requests. [Highlight prompt and candidate logic](../../apps/downloader/app/prompts/highlights_v2.py).

## What to improve first

1. **Improve caption retrieval and reuse.** Caption-backed transcription took a median of 5.3s. A usable caption track avoids full-source inference, the biggest opportunity on this host. Measure caption retrieval failures by source and compare seconds per source minute, transcript accuracy, and clip agreement when testing any change to the local model.
2. **Resume interrupted audio jobs.** The checkpoint branch skips completed windows and publishes progress as they finish. That reduces repeated inference on the hours-long path. Clean first-pass CPU time is comparable, and the cause of the production `WORKER_LOST` exits remains unverified.
3. **Measure and reduce the source and preview backlog.** Compare source browser startup, metadata resolution, direct download, Opus conversion, and segment preparation independently. Test a faster conversion or remux when the source format permits it. Replay interactive and background preview traffic together to see whether reserving a media slot for interactive requests helps. Verify the effect with the checkout's first-playable and click-to-ready metrics. [Worker timing](../../apps/downloader/app/worker.py), [preview timing](../../apps/downloader/app/candidate_batch.py).

Highlight selection is a lower latency priority. The complete AI stage took 15–55s in the recent successful projects. Eliminating even its entire median duration would recover about 46s, while the slow transcription and media paths contributed minutes or hours.

## Verification

I queried production in read-only transactions and matched job timestamps against retained worker events and continuation links. The shortlist runs returned ten candidates each. I refreshed GitNexus and ran `detect_changes --scope compare --base-ref e9876b2`. The graph attributed unrelated web flows to the Python Whisper settings function, so I checked the callers and migration entry points against source. The checkpoint implementation and tests are in the local `codex/resumable-whisper` branch. [Approved design](../superpowers/specs/2026-12-29-resumable-whisper-design.md).

The worker test run passed 113 tests against disposable PostgreSQL. Coverage included automatic reclaim, manual retry, silent and corrupt windows, fallback artifact changes, upload failure, a changed source, and exactly one continuation. A separate migration check applied the deployed migration sequence with the new migration and checked row-level security on both checkpoint tables. The two sampled properties detected all three targeted defects planted by `100x`. [Verification ledger](../../verify/ledger.tsv), [mutation reports](../../verify/mutation/).

Run the affected tests from `apps/downloader` with `TEST_DATABASE_URL` pointing to disposable PostgreSQL.

```sh
uv run --locked pytest tests/test_transcribe_handler.py tests/test_transcription.py tests/test_transcription_checkpoints.py tests/test_reaper.py tests/test_worker.py -k 'not test_persistent_pss_sampling_failure_respects_the_worker_retry_budget' -q
```

The Windows run excluded the Linux PSS test. Ruff passed for the transcription modules and tests. The four `worker.py` lint findings also occur on the deployed revision.
