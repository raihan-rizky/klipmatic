# YouTube Preview Recovery Implementation Plan

> **For agentic workers** Use superpowers:executing-plans for native execution. Check off each step after its verification passes.

**Goal** Restore playable previews and saved edits for existing YouTube candidates through the Coolify worker.

**Architecture** The browser helper owns one bootstrap deadline and two lease allocations. Python logs sanitized failure provenance, preserves the supervisor's reason, and settles retries through the existing queue. The operator verifier checks the exact candidate range on the release image.

**Tech stack** Node 24, Chrome DevTools MCP, proxy-chain, Python 3.12, FFmpeg, Docker, Coolify.

**Spec** [Pemulihan pratinjau YouTube di Riwayat](../specs/2026-12-17-youtube-preview-recovery-design.md)

## Global constraints

- Use one 120-second bootstrap deadline and at most two CLIProxy allocations per queue attempt. Persist verified egress through the existing acknowledgement before source access.
- Capture cookies and user agent with a clean Chrome profile. Close Chrome before extraction, then close the relay before direct VPS media transfer.
- Keep one active browser session per worker and the existing 2 GiB container limit. Use the current queue budget of three attempts with 60- and 300-second delays and any longer `Retry-After`.
- Use structured log enums and numeric status codes. Keep credentials, headers, fingerprints, and signed media URLs in their private contexts.
- Run the exact-source gate on an isolated candidate image. Push, rollout, and production replay require explicit authorization.

## Review focus

- A rejected allocation followed by a failed Chrome egress check consumes both allowed leases.
- An egress mismatch or tunnel refusal after Chrome starts cleans up the old session and uses a distinct verified identity.
- A proxy CONNECT 404 and an origin 404 have different recovery behavior.
- A worker resource stop can break the browser protocol while the caller waits for readiness. Preserve the worker's reason.
- A verifier using a nonzero range must seek to that range and prove it decoded the requested duration.

## Task 1. Browser bootstrap and handoff

**Files** `apps/downloader/browser-runtime/proxy.mjs`, `browser.mjs`, `runner.mjs`, `metadata.mjs`, and the existing browser-runtime tests.

**Interface** `startSession(input, options)` returns the existing ready context with Chrome already stopped. Each call to `allocateLease(config, { excludedEgress, maxAllocations: 1, deadlineEpochMs, signal })` consumes one allocation. A helper failure carries an allowed `phase`, `responseFrom`, `httpStatus`, and optional `retryAfterEpochMs`. An in-attempt replacement emits a sanitized `bootstrap_retry` diagnostic before the next allocation.

- [ ] Add failing tests for early Chrome closure with a working relay and retained cookie, for fresh browser egress recovery, and for a failed allocation plus egress failure consuming the shared two-allocation budget. The second session must begin after the first profile and relay are closed.
- [ ] Add failing proxy and protocol tests for a stalled CONNECT within the lease deadline, proxy CONNECT 404 provenance, an upstream cooldown that blocks an immediate replacement, and redaction of error context.
- [ ] Run `npm --prefix apps/downloader/browser-runtime test` and confirm the new regressions fail for the expected behavior.
- [ ] Make the bootstrap loop own the lease budget and fixed deadline. Preserve allocation failures, use `proxy-chain` tunnel events for the configured probe, bound the probe with a deadline that covers stalled responses, and reuse one retry-header parser across the helper. A transient proxy failure during egress verification can use the spare allocation after cleanup. Final cleanup failure, cancellation, and a provider cooldown end the current bootstrap. Stop Chrome after cookie capture and verify the same lease before yielding the extractor context.
- [ ] Run all browser-runtime tests and commit the browser helper changes.

## Task 2. Preserve worker failure provenance

**Files** `apps/downloader/app/browser_protocol.py`, `errors.py`, `source_session.py`, `source_errors.py`, `source_extract.py`, `source_provider.py`, `media_transfer.py`, `media_batch.py`, `observability.py`, `worker.py` and focused Python tests.

**Interface** `JobError` accepts optional `phase` and `response_from`. Python validates Node diagnostic fields before using them, logs a recovered `bootstrap_retry` event once, and uses the fields in final and scheduled retry logs. The queue stores its existing public phase, reason, and HTTP status fields.

- [ ] Add a failing protocol test for proxy 404 and a helper replacement diagnostic. Assert the log includes the allowed phase and numeric status and omits injected raw values. Add extractor tests that compare a typed relay tunnel failure with an actual source HTTP 404.
- [ ] Add a failing test where the resource monitor interrupts readiness and the helper returns cancellation. Assert the original capacity code and cleanup. Exercise the final and retry log fields through the existing worker tests.
- [ ] Run the focused Python tests and confirm the missing fields or overwritten failure cause the failures.
- [ ] Decode the allowlisted diagnostic fields, carry the original error through media aggregation, and emit safe fields in worker logs. Use the structured HTTP origin when available, recognize pinned yt-dlp proxy tunnel failures, and preserve the supervisor's error when it interrupts bootstrap.
- [ ] Run the worker tests with an isolated PostgreSQL database and commit the diagnostic changes.

## Task 3. Verify the actual candidate range

**Files** `apps/downloader/scripts/verify_source_download.py`, `apps/downloader/tests/test_source_download_verifier.py`, `docs/operations/browser-source-sessions.md`.

**Interface** Add `segment_start=0` to `verify` and expose `--segment-start`. Cap video verification at 120 seconds and retain the 60-second cap for a separate audio sample. Use `--video-only` to resolve and verify the same video and audio tracks the preview worker requests. Validate the combined range against the existing source duration limit.

- [ ] Add a failing test that uses a nonzero start with the synthetic media origin. Check the reported range, decoded duration, direct transfer, and cleanup. Cover a negative start and a range beyond the limit.
- [ ] Run the focused verifier tests, implement the range option, then rerun the tests and update the runbook.
- [ ] Run the pinned Linux Chrome and FFmpeg verifier. Run the same candidate image in an isolated container on the VPS network with `--url https://www.youtube.com/watch?v=CdZccrrQiCA --video-only --segment-start 1532 --segment-seconds 76`. Keep the resource and cleanup report. Commit the verifier and runbook changes.
- [ ] After release authorization and successful Coolify CI/CD, prepare a preview from the existing project. Verify zero duplicate active jobs, actual video playback, saving a change, and reopening the same clip and zoom from **Editor Tersimpan** after reload.
