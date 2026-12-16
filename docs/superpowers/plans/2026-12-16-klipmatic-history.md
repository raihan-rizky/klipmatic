# Klipmatic History Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans to implement this plan locally. Steps use checkboxes for tracking.

**Goal**  Let creators find analysis progress, saved candidates, editable work and finished HyperFrames videos in Riwayat.

**Architecture**  Read a paginated timeline from the existing project, clip and export records. Refresh visible analysis summaries in one request. Reuse current editor, retry and media-delivery routes.

**Tech stack**  Next.js App Router, React, Postgres.js, Vitest.

**Spec**  [Riwayat Klipmatic](../specs/2026-12-16-analysis-history-design.md)

## Review focus

- An existing saved analysis stays visible once its previews finish or fail.
- A second account cannot list another owner's work or video URLs.
- A draft opened solely for preview does not appear as edited work.
- A draft opened from history keeps its ID when media expires.
- A failed or incomplete export stays out of Video Tersimpan.

## History data

- [x] In `apps/web/test/history.test.ts`, exercise typed history rows against the migrated database, including a shared source owned through two different projects, a seed clip, an edited clip, a HyperFrames draft, ready and unfinished exports, and equal timestamp boundaries. Expect each view to return matching owned items and the page cursor to resume without duplicates.
- [x] Run `node node_modules/vitest/vitest.mjs run apps/web/test/history.test.ts` with the isolated database and observe the missing history implementation.
- [x] Add `apps/web/lib/history.ts` for view and result types and query-safe navigation. Add `apps/web/lib/historyQueries.ts` with `listHistory(sql, userId, view, cursor?)` and `readAnalysisProgress(sql, userId, projectIds)`. Use existing tables, a newest-first page of 20 and a batched progress query. Run the focused test to verify ownership, sorting, and publication.

## History page and feedback

- [x] Add `/projects` and a private `/api/history/progress` read route. Build the four views in `apps/web/components/history/HistoryList.tsx` with playable videos, the current analysis stage, and visible empty and reconnect states. Verify view changes, keyboard order, phone layout, and playback in a local browser.
- [x] Add the main navigation link and safe sign-in return. Update the analysis page to refresh when its stage changes, show the saved count as soon as candidates exist, and show progress while previews are prepared.
- [x] Keep preview-only seeds out of the resume action. Pass the saved clip ID through the existing create-or-reopen endpoint to recover expired segments. If a pre-rendered preview expires, prepare and play the source segment through that path. Cover exact draft recovery, ownership and fallback with tests.
- [x] Add a save-before-return action to the clip editor and link saved HyperFrames files to Video Tersimpan. Note that ordinary clip exports download to the device. Verify the saved edit on a reload and exercise a failed save before returning.
- [x] Add **Simpan draf** to the HyperFrames prompt panel. Reuse project creation, the existing upload checks, and the versioned draft save. Verify that a prompt-only project appears in Editor Tersimpan without a render or generation request.

## Local verification

- [x] Run focused tests, the web test suite and web typecheck. Check the local build and use an isolated account and media fixture to verify all views and their actions. Report the local address and the verification limits.

Chrome verified the analysis handoff, preview recovery, save retry and reload, prompt-only draft recovery, MP4 playback and download, and account isolation using local fixtures. The first suite run passed 470 of 473 tests. The three tests that reached the five-second limit passed in a serial rerun with a 20-second limit. The optimized build served `/projects` and `/api/health` locally. Next.js could not finish packaging the standalone build because Windows denied dependency symlink creation.
