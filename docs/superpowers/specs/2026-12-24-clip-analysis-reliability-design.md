# Clip analysis pipeline recovery

Creators should be able to continue from the last usable result when a step in clip analysis fails. On `pos-vps`, an ingest job recovered from a proxy failure on its third attempt and resolved the video. YouTube then returned HTTP 429 during caption fetch, and the job ended before it could use the audio transcription path. The downstream steps also have gaps after their normal recovery paths are exhausted.

## Approaches

- **Keep the normal paths and recover at the affected step.** This is the selected approach. Reuse saved audio, transcripts and media. Give AI providers a bounded window to recover before publishing basic suggestions from the transcript. Fallbacks take extra processing time and can yield simpler results.
- **Change the defaults to audio transcription and transcript rules.** This avoids the optional caption and highlight providers more often. It increases worker load on healthy jobs and lowers highlight quality when AI is available.
- **Retry the same paths with longer backoff.** This is a smaller change and helps during short outages. It still leaves creators waiting on the same operation when a provider or optional render repeatedly fails.

## Ambil video

- Apply recovery only when a YouTube ingest has passed metadata resolution and a caption or transcript fetch returns HTTP 429. Metadata, proxy and audio errors follow their existing handling. Private, restricted and unavailable sources keep their existing terminal outcomes.
- Close the source session before releasing the worker lane. Atomically schedule the same job for recovery and record its recovery state in the database under the current claim. Use the later of a five-minute cooldown and a valid upstream `Retry-After`. The queue should be able to claim the job on any worker after that time, even when the caption failure was on the last ordinary attempt.
- Give the recovery claim its own attempt identity. Keep the single recovery allowance durable across worker restarts and lease recovery. Use a fresh source session, preserve the existing per-job lease budget and egress exclusions, and go straight to the existing audio path. If the lease budget is exhausted or recovery fails, end with the applicable failure and leave manual retry available under its existing rules.
- Keep cache checks, source authorization, and the atomic handoff to transcription. A successful recovery creates one continuation. Show the caption cooldown in the existing progress display.

## Transkripsi

- Validate and reuse the saved transcript when usable. Otherwise, transcribe the saved audio using the configured path. Preserve existing provider routing and local Whisper capacity waits.
- If local Whisper encounters a recoverable failure or produces unusable timing, try one smaller local model on the same verified audio. Use a distinct smaller model when available, with the existing local slot and resource budgets. Verify that the fallback model is available to the worker in the build or provisioning check. Release the failed model's resources before the second pass. A capacity wait does not consume the fallback.
- Validate nonempty words and finite timing within the video duration before publication. Record the actual model and distinguish the fallback result from a primary-model cache hit. A valid fallback transcript can still be reused by the pipeline on a retry. If both paths fail or the audio contains no usable speech, keep the saved audio and report the transcription failure. Publish one transcript continuation for analysis.

## Cari highlight

- Try the existing configured AI routes. For recoverable provider failures or unusable output, give the providers up to five minutes from the first recoverable failure, with an earlier cutoff if required by the existing execution deadline. Allow time to publish the fallback. Park between eligible attempts so the worker slot is available. Use the shared provider cooldowns and `Retry-After`. If the dispatch budget runs out first, park until the cutoff without issuing more calls. If an eligible route recovers within the window and returns valid candidates, publish its result.
- When the provider wait expires without a usable result, generate **Saran dari transkrip** locally. Use the existing timed speech blocks and clip-length limits. Select a bounded set of distinct, in-range suggestions around natural speech boundaries. Derive the title and hook from actual words and identify the origin in the results. A transcript without a valid clip window remains a clear no-results outcome.
- Honor current credentials and source ownership. Preserve setup errors when there is no eligible provider configuration. Keep the wait deadline durable across workers and followers. Persist the fallback's origin and transcript revision separately from successful AI results so a later analysis can use a recovered provider. Publish once per project under the existing attempt fence. Keep published ranges and candidate identities stable.

## Siapkan pratinjau

- Keep candidates usable when poster generation or portrait rendering fails. Use the existing placeholder for an unavailable thumbnail. If a portrait preview fails preparation or playback, automatically try the verified original segment for that candidate when the viewer has access. Keep the selected candidate and use the same owner and entitlement checks as the source route.
- If a stored media object is gone, invalidate the exact stale reference and let the creator request preparation for that candidate again. Join an existing preparation if one is active. Reuse available segments before opening another source session. Attempt each playable alternate at most once per open and show the existing recovery action when neither plays. Leave the candidate list and other previews available.

## Shared constraints

Keep waiting jobs off worker lanes. Reuse the existing queue, lease fencing, access checks, source session boundaries, artifact validation and continuation transactions. Status and diagnostics carry only safe failure categories and the active recovery phase. Keep transient waits distinct from permanent source or permission errors.

## Verification

- Use a disposable database and local source fixtures for a caption 429 on the last ordinary attempt. Cover the cooldown, `Retry-After`, a fresh recovery claim, exhausted lease allowance, and one transcription continuation.
- Verify that cached transcripts and successful primary transcription still work. Exercise recoverable failure, invalid timing, successful smaller model output, no usable speech, and exhausted fallback.
- Simulate an AI provider recovering before the deadline and all routes staying unavailable through it. Verify the wait, call budget, restart and follower behavior, transcript-grounded ranges, clear result origin, and one publication without replacing a valid AI result.
- Exercise a broken portrait preview, a playable authorized source segment, a viewer without source entitlement, and missing media. Verify the exact candidate can be retried without discarding other results. Simulate stale claims at all write boundaries and verify existing jobs continue to work.
