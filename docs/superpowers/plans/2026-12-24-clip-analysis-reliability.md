# Clip Analysis Reliability Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal** Recover independently from eligible failures in each of the four clip analysis steps.

**Architecture** Preserve the existing stage boundaries, authorization, artifacts and queue. Use one fenced caption recovery, a smaller local transcription model, a durable AI wait with transcript suggestions after expiry, and authorized preview playback fallback.

**Tech stack** Python, psycopg, PostgreSQL, Next.js, React, pytest and Vitest.

**Spec** `docs/superpowers/specs/2026-12-24-clip-analysis-reliability-design.md`

## Global Constraints

- Preserve the current checkout and its existing edits. Run database tests on a disposable local database. Deployments and production replay require explicit authorization.
- Apply the five-minute caption cooldown or longer `Retry-After`. Preserve the per-job egress budget and queue fences.
- Give configured AI providers up to five minutes after the first recoverable failure, within existing execution and dispatch budgets. Keep published candidates and preview entitlements stable.
- Reuse the existing screen structure and Indonesian status copy. A plain origin label and the existing error actions map directly to the available result and recovery path.

## Review Focus

- A final caption 429 still yields one fresh claim. A stale worker or an exhausted budget cannot schedule another transfer.
- A valid smaller-model transcript survives retry and cannot masquerade as the primary model.
- Provider runs with no remaining dispatches wait to the existing cutoff. Provider recovery before the cutoff wins.
- A verified source segment remains playable after a portrait error. Users without the source entitlement cannot access these bytes through the fallback.
- Recover only from the exact missing preview object, and reuse any candidate preparation already in progress.

### 1. Caption cooldown and audio recovery

- [x] Pin final-attempt caption 429, `Retry-After`, continued regular handling for metadata 429, exhausted leases, and one recovery continuation in `apps/downloader/tests/test_ingest_retry.py`.
- [x] Implement a fenced transition in `apps/downloader/app/handlers/ingest.py`. Store the recovery claim number in `download_session_state` and the cooldown in the job's `run_after`. Have a resumed claim use a fresh session and skip caption calls. Honor the remaining lease budget. A lost or failed recovery claim cannot run audio again automatically.
- [x] Run the ingest and queue cases on disposable PostgreSQL, plus the Node browser and proxy fixtures. The Python source-session fixtures require a Linux host.

### 2. Transcription fallback

- [x] Pin smaller-model success after recoverable local failure, validation and reuse of saved output, and failure for invalid output in `apps/downloader/tests/test_transcribe_handler.py` and the local transcription tests.
- [x] Implement one smaller-model recovery inside the existing local transcription slot. Record actual model provenance and reuse the saved artifact through the existing handler. Add an available-model build or provisioning check.
- [x] Run the affected transcription tests and verify the audio reused by the successful recovery is the already stored audio.

### 3. Provider wait and transcript suggestions

- [x] Pin recovery before the deadline, timeout with valid transcript clips, dispatch budget exhaustion, and shared followers in `apps/downloader/tests/test_analyze_handler.py` and `test_shared_analysis.py`.
- [x] Implement a durable fallback cutoff in `apps/downloader/app/handlers/analyze.py` and the shared analysis state. Reuse provider cooldowns and dispatch limits. Publish a local candidate set based on timed speech blocks only after the cutoff. Tag the candidate origin as `transcript_fallback` and keep that outcome out of the successful AI cache for later analyses.
- [x] Run the analysis and dispatch tests and inspect project ownership and publication fencing.

### 4. Preview and progress UI

- [x] Pin the playback switch, existing retry for a missing object, preserved source entitlement, and label output in the affected React, route and progress tests.
- [x] In the existing candidate routes and modal, expose and use the authorized source segment after portrait failure. Recover an exact missing reference and reuse any pending preparation. Render **Saran dari transkrip** only for `transcript_fallback`. Surface the cooldown in the existing progress component.
- [x] Run affected Vitest tests and `bun run typecheck`. Verify playback transitions, focus and feedback in the current layout.

### Integration

- [x] Review the final diff with GitNexus `detect_changes` and confirm callers and unused-code findings against source.
- [x] Run the affected Python and TypeScript suites with disposable PostgreSQL fixtures that apply the full migration chain.

### UI delivery checks

- **Function and states passed.** Vitest exercised the cooldown status, loading and failure feedback, automatic playback fallback, manual retry and the clip-scoped preparation route. A missing object or an unavailable preview leaves the other candidates usable.
- **Keyboard and layout passed.** The browser fixture opened the candidate preview, showed the recovery button and closed with Escape, returning focus to the originating card. At 320, 390 and 1024 pixels the dialog stayed within the viewport and the recovery button was 46 pixels high.
- **Copy and contrast passed.** The origin label identifies actual transcript-based suggestions. It takes the place of the AI quality score. Measured contrast was 6.48:1 in the modal and 6.94:1 on the card. The recovery button measured 15.56:1.
- **Visual direction passed.** Energy 2, rhythm 2 and motion 1 follow the existing Klipmatic studio. The video remains the focus. The existing lime action identifies recovery. The change uses the existing cards, media frame and buttons with no new asset or animation.
