# YouTube first-attempt source reuse

> **For agentic workers** Execute this plan with `superpowers:executing-plans` and test-driven development. Keep the two production changes independently testable.

**Goal** Reduce source requests between a fresh authorized YouTube import and a thumbnail and playable preview with audio.

**Architecture** Prefer validated metadata already delivered to the current browser. For new YouTube analyses, prepare the thumbnail and preview from the same verified candidate range within the existing fenced job.

**Tech stack** Chrome DevTools MCP, Python worker, PostgreSQL, FFmpeg, and private object storage.

**Spec** The approved option A. The earlier investigation and retry patch are recorded in `9921919`. Use the refreshed `560c391` main and production baseline for this branch.

## Global constraints

- Use the verified source session and the existing transfer path. Honor source rights, login requirements, and cooldowns. An explicit refusal never authorizes another route.
- Keep the browser and relay cleanup, session quotas, ownership fences, private storage, and the existing queue and client contracts.
- Approve production only after both exact sources pass cold staging on attempt one without bootstrap or queue retries, and the candidate passes CI and ordinary staging qualification.
- Use disposable stores and the authorized source configuration for staging. Keep paid provider calls out of this qualification unless approved.

## Review focus

- Missing or mismatched video ID, an invalid duration, and incomplete page data must use ordinary extraction without promoting an unknown source to public.
- A watch-page or extractor 429 must preserve a valid Retry-After and stop further source requests in that attempt.
- Explicit playback refusal must reach the worker as a typed source error.
- When one candidate output fails after another was committed, the next attempt must keep the ready output and finish the existing continuation once.
- Previously queued thumbnail and preview jobs and non-YouTube projects must remain compatible.

## Task 1. Reuse metadata from the current page

- [ ] Add browser runtime tests that supply matching, mismatched, and refused player data through the existing browser fixture. Assert the ready frame is bounded and contains only safe metadata. Exercise 429 at the watch document and the existing context HEAD.
- [ ] Add a Python probe regression that supplies valid page metadata while the extractor boundary fails. Exercise missing fields, mismatched ID, unknown visibility, and a duration beyond the existing four-hour limit. Run both sets before implementing.
- [ ] Carry optional `pageMetadata` in `browser.mjs` and `SessionReady`. Validate the canonical watch URL, player ID, access state, and duration. Use only the already loaded response. Recognize source refusal and rate limits before further requests and preserve the queue cooldown.
- [ ] Prefer verified page metadata in `probe_with_fallback`. Preserve the ordinary extractor for incomplete data. On the same transport, make yt-dlp propagate 429 even in optional player requests. Cover this behavior against the pinned extractor.
- [ ] Run the browser test suite and the Python provider regressions. Commit the metadata change.

## Task 2. Reuse the verified candidate range

- [ ] Test that the normal thumbnail handler for a new YouTube analysis downloads one full authorized range, persists both outputs, and completes its existing preview continuation without another source session. Check retry after a partial output and a previous job with only thumbnails queued.
- [ ] Set `reuse_candidate_range` on the thumbnail continuation in `handlers/analyze.py` for a YouTube source.
- [ ] Keep one staged range per candidate in `candidate_batch.py` and `media_batch.py`. Publish the thumbnail as soon as it validates, then generate a 9:16 preview with audio from the same file. Reuse the existing renderer and its validation. Preserve ready rows and finish the existing continuation.
- [ ] Run the handler suite and a controlled end-to-end check with actual FFmpeg and isolated storage. Report the count of range transfers separately from metadata probe counts. Commit the range change.

## Task 3. Review and qualify the release

- [ ] Review the branch against the current main and run the project checks.
- [ ] Use one cold job for `PkIZoV0G_DQ` and one for `srREmJr8BwI` with authorized access after any cooldown. Verify all stages, a stored thumbnail, full preview decode with audio, and an attempt count of one everywhere. A source refusal, cooldown, or any retry leaves qualification pending.
- [ ] Record job stages and artifacts, where to inspect them, and exact revision. Continue through the existing CI, staging, and production path only when all release gates pass.
