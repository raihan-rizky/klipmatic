# Klipmatic Editor Precision and Generation Implementation Plan

> **For agentic workers** · Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task by task. Track work with checkboxes.

**Goal** · Show users what they are waiting for, deliver each usable layer immediately, and let them make precise timeline and canvas edits during generation.

**Architecture** · Keep the versioned composition and pending-slot checkpoints. Store attempt timing and slot outcomes alongside each run, then return them through the existing owner-scoped editor read. Keep timeline and canvas gesture previews transient and commit the resulting field changes through the editor's existing history and autosave.

**Tech Stack** · PostgreSQL 16, Python Downloader worker, Next.js and React, Supabase Realtime, HyperFrames canvas, Vitest, pytest, Puppeteer.

**Spec** · [Approved editor design](../specs/2026-12-16-klipmatic-editor-precision-and-generation-design.md)

## Global constraints

- Ship the existing generation flow with progressive publication, manual skeleton editing, and the current generation provider and model.
- Offer an approximate time remaining with at least 20 recent comparable successful samples. Keep historical aggregation off the two-second editor polling path.
- Scope editor reads by owner, project, and revision. Record only timing, count, and slot metadata in telemetry. Keep prompts, input images, and layer contents out of it.
- Use English for new editor labels and technical terms. Support reduced motion and announce meaningful transitions without announcing elapsed-time ticks.
- Use integer frames, maintain existing layer and group validation, and keep gestures and generation updates independently reversible.
- Begin browser-side export on **Render MP4** or **Render ready layers**. Publish to Saved Videos after upload verification.
- The database change is additive. Older jobs, layers, browser exports, and mixed worker and web versions need usable fallbacks during rollout.

## Review focus

- A timed-out worker can send a late write after a retry. Check that the lease, attempt, and slot outcome exclude that write in Task 1.
- A prepared effect can become drawable in the same checkpoint as its target or during failure settlement. Check that it contributes one ready slot in Task 1.
- A slow poll response can arrive after a newer result or after switching revisions. Check that it leaves the current edit, connection state, and progress intact in Task 3.
- A dragged child may have legacy timing outside a trimmed parent, and another layer can arrive during a drag. Check that the old range stays usable and snap targets stay stable in Task 5.
- An overlapping layer can be hidden, clipped by a transformed group, or invisible at the playhead. Check selection order, coordinate conversion, and exported pixels in Tasks 6 and 7.

---

## Task 1 · Record generation attempts, stage timestamps, and slot outcomes

**Files** · Add `packages/db/migrations/0012_hyperframe_generation_progress.sql` and `packages/db/test/layerGenerationProgress.test.ts`. Update `packages/db/src/schema.ts`, `apps/downloader/app/hyperframes/layer_generation.py`, `apps/web/lib/hyperframes/layers.ts`, `apps/downloader/tests/test_hyperframe_layer_stream.py`, and `apps/web/test/hyperframesLayers.test.ts`.

**Interfaces**

- `hyperframe_layer_run_attempts` has primary key `(run_id, attempt)` and cascades with its run. It carries `mode` (`scene | new | change`), `preset`, `has_media`, `queued_at`, `claimed_at`, `media_started_at`, `media_prepared_at`, `dispatched_at`, `first_content_at`, `first_ready_at`, `updated_at`, `finished_at`, nullable `prompt_bytes`, and nullable `outcome` (`completed | failed | superseded`). Keep `slots` as an ordered, nullable JSON array and `ready_count` as a nonnegative integer. Null slots mean the plan is pending. Slots contain `id`, `state` (`pending | ready | failed | skipped`), optional `dependencyId` and `reason`, and nullable `settledAt`. Reasons are `manual_takeover`, `group_removed`, `layer_removed`, and `superseded`. An available suggestion counts as a ready result for its change request.
- `record_layer_generation_stage(run_id uuid, attempt integer, milestone text, prompt_bytes integer default null) returns void` records database-clock timestamps for `media_started`, `media_prepared`, `dispatched`, and `first_content`. At dispatch record the UTF-8 length of the prompt. Preserve the first observation and ignore writes to terminal or older attempts.
- `record_layer_generation_slots(run_id uuid, attempt integer, accepted_plan jsonb, slot_updates jsonb) returns void` accepts a plan once when non-null and applies slot updates keyed by `id`. It makes settled outcomes idempotent, timestamps ready publications, derives `ready_count` from the ordered slots, and sets `first_ready_at` on the first real publication.
- The existing job ID and run ID remain the retry and ownership references. Explicit retries enqueue a new run and plan for the unfinished slots. Existing rows with no telemetry remain readable.

- [ ] Add failing checks in `layerGenerationProgress.test.ts`, `test_hyperframe_layer_stream.py`, and `hyperframesLayers.test.ts`. Extend the existing fixture with an independently observing connection and test both normal failure and `settle_worker_job` timeout.

  ```ts
  expect(queued).toMatchObject({ attempt: 1, claimed_at: null, slots: null, ready_count: 0 })
  expect(withTitleAndEffect.slots.map(({ id, state }) => [id, state])).toEqual([
    ['bg', 'pending'], ['title', 'ready'], ['effect', 'ready'], ['caption', 'pending'],
  ])
  expect(withTitleAndEffect.ready_count).toBe(2)
  expect(afterTimeout.slots.find(slot => slot.id === 'caption').state).toBe('failed')
  expect(afterLateCheckpoint).toEqual(afterTimeout)
  expect(afterManualTakeover.slots[0]).toMatchObject({ state: 'skipped', reason: 'manual_takeover' })
  expect(afterGroupDeletion.slots[0]).toMatchObject({ state: 'skipped', reason: 'group_removed' })
  expect(newestResult.before.id).toBe(oldestResultTargetId)
  expect(supersededRun.outcome).toBe('superseded')
  expect(scene.suggestions.some(result => result.id === supersededRun.runId)).toBe(false)
  ```

- [ ] Run `bun run test packages/db/test/layerGenerationProgress.test.ts apps/web/test/hyperframesLayers.test.ts` and `uv run --locked pytest -q tests/test_hyperframe_layer_stream.py` from `apps/downloader` for the Python test. Expect failures on the absent attempt table and missing outcomes.
- [ ] Add the migration and Drizzle schema. Initialize attempts from layered job inserts and capture `jobs.locked_at` on the queued-to-running transition. Ignore heartbeat updates, and leave a deferred, unstarted claim queued if the attempt number is refunded. Seed known slots from the run's own pending rows in order. Derive the initial media flag from eligible revision image inputs and the preset flag from the submitted style. Use a deferred run-status trigger for terminal recording so both Python failure and SQL timeout have finished updating the scene. Resolve a terminal prepared slot as ready only if its run published it, and mark unresolved slots failed. Preserve any earlier ready or skipped outcome. Enable RLS with server-only access. Use the existing sorted production migration runner.
- [ ] Instrument `load_run`, `generate_layers`, `checkpoint_plan`, and `checkpoint_layer`. Keep all writes lease-checked. Record input preparation start and finish around actual work, AI dispatch before iteration, and first content after a complete usable record validates. Commit an accepted plan and its prepared slots with the existing scene checkpoint. Keep effects pending with their dependency until `release_prepared` inserts them. Record published slots and their timestamps before committing each scene write. Wake the existing Jobs Realtime subscription using `jobs.updated_at` in the same transaction. Acquire the attempt row after the scene when a transaction edits both.
- [ ] Extend `saveLayerEdit` and `enqueueLayerRun` to settle manual and removed slots under the same scene lock. A newer change run supersedes the older active run for that layer. Older responses clear only their own work and skip publishing a suggestion. Check the run ordinal before retry so a stale retry cannot replace the newest row.
- [ ] Rerun the checks and the existing `packages/db/test/workerJobs.test.ts`. Require chronological stage timestamps, equal counts after replay, exact per-run outcomes on concurrent prompts, and unchanged equivalent polling data for a pre-migration run.
- [ ] Commit the migration, hooks, and tests as `feat: record durable layer generation progress`.

## Task 2 · Expose owned progress and calculate ETA ranges at milestones

**Files** · Add `packages/db/migrations/0013_hyperframe_generation_estimates.sql` and `apps/web/lib/hyperframes/generationProgress.ts`. Update `packages/db/src/schema.ts`, `packages/db/test/layerGenerationProgress.test.ts`, `apps/web/lib/hyperframes/layers.ts`, and `apps/web/test/hyperframesLayers.test.ts`.

**Interfaces**

- `refresh_layer_generation_estimate(run_id uuid, attempt integer) returns void` stores nullable `eta_lower_at` and `eta_upper_at` on the attempt. Compute them when the attempt is queued, its visible stage changes, or a ready or skipped slot changes the remaining count.
- `LayerGenerationReport = { observedAt: string; scene: LayerGenerationRun | null; byLayer: Record<string, LayerGenerationRun> }`. Each run has `runId`, `attempt`, `mode`, `stage`, `queuedAt`, `stageAt`, `finishedAt`, `readyCount`, `slots`, `retryable`, and `eta: { lowerAt: string; upperAt: string } | null`. Slot states and reasons match Task 1 and times are ISO strings. Stage values are `queued | starting | preparing_media | waiting_for_ai | generating_layers | completed | failed | superseded`.
- `LayerSceneDto.generation?: LayerGenerationReport` comes from `getLayerScene`. Keep `workerProgress` for worker availability and recovery. Read progress and the composition in the same scoped SQL statement. A report includes the newest scene attempt and only the latest run for each existing or pending layer. Blank and old scenes may lack a report.

- [ ] Add failing tests for comparable cohorts, terminal state, permission boundaries, and stable composition sequence. Seed 19 and then 20 recent successes at the waiting-for-AI milestone. Use ten each of 20-second and 40-second residuals at 20 samples.

  ```ts
  expect(atNineteen.eta).toBeNull()
  expect(atTwenty.eta).toEqual({ lowerAt: '2026-12-16T10:00:20.000Z', upperAt: '2026-12-16T10:00:40.000Z' })
  expect(afterStage.sequence).toBe(beforeStage.sequence)
  expect(afterStage.generation!.byLayer.title.stage).toBe('waiting_for_ai')
  expect(afterNewerPrompt.generation!.byLayer.title.runId).toBe(newerRunId)
  await expect(getLayerScene(sql, otherUserId, projectId, revisionId)).rejects.toMatchObject({ status: 404 })
  ```

- [ ] Run `bun run test packages/db/test/layerGenerationProgress.test.ts apps/web/test/hyperframesLayers.test.ts`. Expect missing estimates and report fields.
- [ ] Sample up to 60 successes finished within 30 days under an index on mode, preset, media use, and finish time. Match the exact phase. During layer publication, match the count of remaining slots after a ready checkpoint and exclude attempts with skipped or failed slots. Measure time from that milestone to completion, use the 20th and 80th percentiles, and store absolute bounds from the active milestone's server timestamp. Round displayed bounds to five-second intervals in Task 3. Keep estimates null with fewer than 20 eligible attempts. Cohort statistics expose only the two resulting bounds. Trigger refresh on attempt insertion or a changed stage or ready or skipped count. Keep the trigger off updates to the ETA columns themselves.
- [ ] Add the report serializer and select each run's newest attempt using its owner-linked project and revision. Derive `retryable` from the owned job or failed run and latest row ownership. When an old job lacks telemetry, show its observed queue or worker state without an ETA. For a mixed-version run that publishes through old checkpoints, keep the composition and existing pending state usable while timing is unavailable. Retain the `after` and `worker=1` route contract. The cursor can return active progress while the composition sequence stays fixed.
- [ ] Rerun the tests. Verify that a different mode is excluded from the ETA cohort and that a different revision's run never appears in the report. A same-sequence stage read must contain the new stage. Exercise an older active job and a newer terminal result.
- [ ] Commit as `feat: serve generation status and calibrated time ranges`.

## Task 3 · Show progress and protect ongoing edits during delivery

**Files** · Add `apps/web/components/hyperframes/LayerGenerationStrip.tsx` and `apps/web/test/LayerGenerationStrip.test.tsx`. Update `LayerBoard.tsx`, `LayerTimeline.tsx`, `LayerInspector.tsx`, `useLayerEditor.ts`, and `layerEditor.module.css` in `apps/web/components/hyperframes/`. Extend `apps/web/test/useLayerEditor.test.tsx` and `apps/web/test/HyperframeLayerControls.test.tsx`.

**Interfaces**

- `LayerGenerationStrip({ run, reconnecting, observedAt, onSelectSlot, onRetry })` takes the current scene run or null, connection state, server observation time, a slot selection callback, and the existing retry handler. Its 1 Hz display clock belongs in the status components. `useLayerEditor` adds `reconnecting: boolean` and retains `remote.generation` through transient failures.
- `LayerTimeline` and `LayerInspector` receive `generationByLayer: LayerGenerationReport['byLayer']`. Pass the matching run for a pending or ready row. Reuse the existing suggestion and manual takeover actions.

- [ ] Add failing tests with a fake clock and deferred fetches. Include a mark selecting a collapsed group's pending layer, a removed row revealing its skip reason, and a late poll from another revision.

  ```ts
  expect(screen.getByText('3 of 6 layers ready')).toBeVisible()
  expect(screen.getByText('About 20–45 s left')).toBeVisible()
  expect(screen.getByText('Taking longer than usual')).toBeVisible()
  expect(screen.queryByText(/About .* left/)).toBeNull()
  expect(screen.getByText('Reconnecting')).toBeVisible()
  expect(result.current.document!.layers.find(layer => layer.id === 'headline')).toMatchObject({ text: 'My edit' })
  expect(result.current.remote!.generation!.scene!.readyCount).toBe(4)
  ```

- [ ] Run `bun run test apps/web/test/LayerGenerationStrip.test.tsx apps/web/test/useLayerEditor.test.tsx apps/web/test/HyperframeLayerControls.test.tsx`. Expect the new progress UI and refresh assertions to fail.
- [ ] Update same-sequence refresh acceptance to merge newer generation and worker snapshots without replacing the local composition or history. Reject responses from an obsolete revision or older observation. Preserve both the last known document and progress on transient fetch or offline failures. Clear reconnecting on the next current successful poll, including a valid unchanged response. Retain polling and use Realtime as a wakeup.
- [ ] Put the strip below the project header. Use accessible per-layer mark buttons with solid, outline, crossed, and dash shapes. Show **Queued**, **Starting worker**, **Preparing media**, **Waiting for AI**, **Generating layers**, or the terminal outcome and counts. Base the ticking display on the observed server offset and freeze at completion. Once the upper bound elapses, show **Taking longer than usual** with elapsed time. On reconnect, keep known marks with **Reconnecting** and suppress stale ETA. Announce stage and ready-count changes via a separate live region.
- [ ] Keep row keys stable as slots publish. Animate the existing rail tile and its mark only on actual readiness. Expand a grouped row on mark selection when necessary, and reveal a skipped detail when no row remains. Show per-run stage, exact dependency where known, errors, or completion in the row and selected inspector, including the existing `Retry` action. Keep an already ready layer's manual controls active while its prompt runs.
- [ ] Resolve suggestions and retry actions against the current run for their row. Keep the manual-conflict review path for that run, and keep worker availability with the queue detail.
- [ ] Rerun the targeted tests. Check at 320 px and 390 px that progress is visible before the preview, the labels remain readable, and a progress tick leaves focus and input values alone. Emulate reduced motion and ensure the state changes remain legible.
- [ ] Commit as `feat: show live generation stages and layer readiness`.

## Task 4 · Shorten add-layer and edit-layer requests

**Files** · Add `apps/downloader/app/hyperframes/layer_prompt.py` and `apps/downloader/tests/test_hyperframe_layer_prompt.py`. Update `apps/downloader/app/hyperframes/layer_generation.py`, `apps/downloader/app/hyperframes/inputs.py`, `apps/downloader/tests/test_hyperframe_layer_stream.py`, and `apps/web/lib/hyperframes/layers.ts` for the media classification.

**Interfaces**

- `build_scoped_prompt(request: dict, document: dict, image_ids: list[str], fonts: list[str]) -> str` accepts only `new` or `change`. Use one complete NDJSON `{"type":"layer","layer":{"id":"…","patch":{…}}}` record with a field allowlist for the selected kind. `scoped_layer_fields(raw: dict, expected: dict) -> dict` decodes that record to the existing `normalize_layer` input and rejects other IDs, kinds, groups, or unknown fields.
- `prepare_inputs(conn, job, storage, revision_id, *, asset_ids: set[str] | None = None) -> list[dict]` keeps the existing behavior for `None`. A set filters owned revision input rows before storage reads. Pass empty for scoped non-image work. For an image, include the explicitly selected asset or eligible owned image references required for the edit. Keep the existing checksum, membership, and normalization validation.

- [ ] Add failing tests around `generate_layers` and the scoped formatter. Exercise wrong IDs, extra fields, image ownership, a fixed effect target, and an omitted field in a partial text edit.

  ```py
  assert "Unrelated long caption" not in scoped_prompt
  assert "previousComposition" not in scoped_prompt
  assert len(scoped_prompt.encode("utf-8")) < len(scene_context_prompt.encode("utf-8"))
  assert result["text"] == "Updated headline"
  assert (result["start"], result["end"], result["hidden"]) == (30, 180, True)
  assert result["groupId"] == "preset"
  assert image_reads == ["owned-input.png"]
  assert effect_result["targetId"] == "headline"
  ```

- [ ] Run `uv run --locked pytest -q tests/test_hyperframe_layer_prompt.py tests/test_hyperframe_layer_stream.py` from `apps/downloader`. Expect full-scene data in current single-layer requests and missing patch support.
- [ ] Keep `prompt_for` for full scenes. For change, include the target layer, output, relevant group or effect target, and owned assets. For new, include the requested slot, at most two neighbors on either side of the insertion point with only ID, kind, position and timing, and the existing valid effect target IDs and names when the kind is effect. Skip parent revision reads for scoped requests. Route the decoded patch through the same normalization and per-slot checkpoint. Classify the enqueue media flag using the same scoped kind and input eligibility as the worker.
- [ ] Rerun the worker tests. Record request byte counts for matched scene, add, and edit fixtures. Assert full-scene prompt equivalence and check that an irrelevant expired input does not block a non-image prompt. Task 7 measures actual provider latency.
- [ ] Commit as `perf: send focused requests for individual layers`.

## Task 5 · Add timeline move, trim, snap, Fit, and zoom

**Files** · Update `layerTimelineState.ts`, `LayerTimeline.tsx`, `LayerBoard.tsx`, `LayerInspector.tsx`, `LayerCanvas.tsx`, and `layerEditor.module.css` under `apps/web/components/hyperframes/`. Update `packages/hyperframes/src/layer-runtime.ts`, `layer-canvas.ts`, and `layer-canvas-media.ts` under the same package. Extend `apps/web/test/HyperframeLayerControls.test.tsx` and `apps/web/test/useLayerEditor.test.tsx`.

**Interfaces**

- `LayerTimingChange = { id: string; start: number; end: number }` and `TimelineGestureKind = 'move' | 'start' | 'end'`. `beginTimelineGesture(scene: Composition, id: string, kind: TimelineGestureKind, playhead: number, trackWidth: number, snap: boolean): TimelineGesture | null` captures original ranges, bounds, snap frames, and pixels per frame. `previewTimelineGesture(gesture: TimelineGesture, dx: number): { ranges: LayerTimingChange[]; snappedFrame: number | null }` is pure. `applyTimelineTiming(scene: Composition, ranges: readonly LayerTimingChange[]): Composition` applies only the changed range fields.
- `LayerBoard` passes transient timing ranges to the preview and calls `change` once on commit. Reuse the existing inspector timing fields and range inputs. Define `LayerTimingOverride = LayerTiming | readonly LayerTiming[]` in `layer-runtime.ts`. The canvas renderer and media preparation use the same override when resolving visible frames, including all ranges during a group move.

- [ ] Extend the timeline tests with a 300-frame project, 600 px track width, headline `[30, 180)`, playhead at `60`, and a roomier parent `[20, 220)`.

  ```ts
  expect(previewTimelineGesture(gesture, 55)).toEqual({ ranges: [{ id: 'headline', start: 60, end: 210 }], snappedFrame: 60 })
  expect(clampedChildRange).toMatchObject({ start: 70, end: 220 })
  expect(legacyClippedChildMove.ranges).toEqual([])
  expect(dragReadyChildWithPendingSibling.ranges).toEqual([{ id: 'headline', start: 40, end: 190 }])
  expect(afterFitScrollLeft).toBe(0)
  expect(onCommit).toHaveBeenCalledOnce()
  expect(afterUndo.layers.map(layer => layer.id)).toContain('newly-ready')
  ```

- [ ] Run `bun run test apps/web/test/HyperframeLayerControls.test.tsx apps/web/test/useLayerEditor.test.tsx packages/hyperframes/test/layer-canvas.test.ts`. Expect missing move and viewport behavior.
- [ ] Snap either edge during a body move and the grabbed edge during a trim within eight CSS pixels of the playhead, project bounds, or visible ready edges. Break ties by distance, then playhead, then lower frame. Freeze the candidates for the gesture. Match the inspector's existing whole-group shift control, which becomes available after its pending children are resolved. Ready children can move within the parent while their siblings are pending, and the group's canvas position remains editable. Clamp whole-group moves against the project using the group and all child ranges. A clipped legacy range that cannot fit keeps its original position with trim available.
- [ ] Use one horizontal scroll viewport with pinned layer names and aligned ruler ticks. Zoom between 1× and 8×, preserve the playhead's viewport position where possible, and restore 1× at scroll offset zero with **Fit**. Preserve a body click as selection. Support one-frame Arrow Left and Arrow Right moves when the clip body has focus and arrow-key trims on the handles. Avoid stealing keys from text inputs.
- [ ] Cancel captured gestures on Escape, pointer cancellation, lost capture, selection change, or conflicting remote timing or parent changes. Preserve a gesture across unrelated edits and new arrivals. Match the renderer's transient timing view and commit against the latest scene using one undo entry. Keep the snapped frame legible, and keep reorder, visibility, and retry controls working.
- [ ] Rerun the tests and check two zoom levels, both handles, touch scrolling, remote conflict, and grouped move preview in Chromium. Require each edit and its undo to keep a concurrently arrived layer.
- [ ] Commit as `feat: add precise timeline movement and snapping`.

## Task 6 · Select and position layers in the preview

**Files** · Add `packages/hyperframes/src/layer-canvas-geometry.ts` and `apps/web/components/hyperframes/LayerCanvasSelection.tsx`. Update `packages/hyperframes/src/layer-canvas.ts`, `apps/web/components/hyperframes/LayerCanvas.tsx`, `LayerBoard.tsx`, `LayerInspector.tsx`, and `layerEditor.module.css`. Extend `packages/hyperframes/test/layer-canvas.test.ts` and add `apps/web/test/LayerCanvasSelection.test.tsx`.

**Interfaces**

- `LayerPosition = { id: string; x: number; y: number }` uses normalized document coordinates. `canvasLayerGeometry(scene: Composition, frame: number, options: { timing?: LayerTimingOverride; position?: LayerPosition; hasImage: (assetId: string) => boolean }): CanvasLayerHit[]` returns drawable bounds in bottom-to-top paint order. Each entry carries `id`, `groupId`, `bounds` in output pixels, and `parentScale` for moving a child in document coordinates. Expose renderer geometry from shared visibility, paint order and transform helpers so hit tests and pixels use the same frame.
- Add an optional third `position` argument to `createLayerCanvasRenderer(...).draw(frame, timing, position)`. `LayerCanvasSelection` takes the current geometry, selected ID, expanded groups, and preview and commit callbacks. Its HTML handles and guides are siblings of the canvas. `LayerBoard` uses the existing `updateLayer` or `updateGroup` on commit.

- [ ] Add failing geometry and selection tests with a scaled group, an overlapping top layer, and different preview sizes. Use a 1080 px wide output, a 360 px viewport, group scale 2, and a 24 px horizontal viewport drag.

  ```ts
  expect(clickedCollapsedGroup).toBe('preset')
  expect(clickedExpandedChild).toBe('headline')
  expect(clickOnHiddenTopLayer).toBe('visible-underneath')
  expect(clickBeyondWipeClip).toBe('visible-underneath')
  expect(committed.x - before.x).toBeCloseTo(1 / 30)
  expect(afterRemotePositionChange).toMatchObject({ committed: false })
  expect(encoderFrameWithOverlay).toEqual(encoderFrameWithoutOverlay)
  ```

- [ ] Run `bun run test apps/web/test/LayerCanvasSelection.test.tsx packages/hyperframes/test/layer-canvas.test.ts`. Expect absent hit geometry and editor overlay.
- [ ] Derive bounds from the existing draw order, timing, visibility, group translations and scales, and effect offsets and clips at the current frame. Keep the configured layout box for text and image selection, and respect canvas and group clipping. Exclude effect-only rows, unavailable images, and zero-opacity items. Select the highest eligible drawable; route a child of a collapsed grouped style to the group. Show the resolved selection in the timeline and inspector without seeking the playhead.
- [ ] Map pointer movement with the canvas client rectangle and the parent's effective scale. Pause during interaction. Preview the transient position with the same renderer and cached media, and show guides within eight viewport pixels of the canvas center or neighboring visible edges and centers. Constrain position with the existing `parseLayer` or `parseLayerGroup` limits, keep the inspector's X and Y inputs consistent, and cancel on a relevant remote conflicting change. Commit just the X and Y fields once. Keep the normal draw path used by browser export free of editor overlay state.
- [ ] Rerun the tests. Confirm matching topmost selection before and after a group expands, handle alignment across portrait and landscape, and identical rendered pixels when only selection chrome changes.
- [ ] Commit as `feat: edit layer position directly in the preview`.

## Task 7 · Qualify the integrated editor and measure speed

**Files** · Extend `apps/web/scripts/staged-browser-export.mjs`, `deploy/run-staging-check.sh`, and `apps/web/test/LayerBrowserExport.test.tsx`. Keep results in `docs/superpowers/verification/2026-12-16-klipmatic-editor-precision-and-generation.md`.

- [ ] Add a partial case alongside the existing complete export check. Use ready text, image, and effect layers plus one pending slot. Seed the pending scene, run, and attempt through the staging runner's disposable database, using its fresh owner and revision. Assert zero export attempts before clicking, one browser attempt on **Render ready layers**, the clicked text and timing in the frozen snapshot, zero server render jobs, owner-only playback and download, and no pending clip or selection guides in the MP4. Wait for snapshot reservation, then publish the fixture slot through the same database and confirm it becomes editable and stays outside that export.
- [ ] Compare the instrumented Task 3 commit with the Task 4 commit on the same isolated generation provider and model. Submit matched synthetic requests through the normal scene and layer prompt endpoints with the same frame count, target kind, assets, and queue conditions. Record sample counts, success rates, request bytes, and median and 90th-percentile times to first ready and completion for scene, add, and edit. Include queue, preparation, and AI waiting times. Compare results with the observed baseline, including full-scene behavior, and report the scoped latency difference with sample counts.
- [ ] Run `bun run test`, `bun run typecheck`, `bun run build`, and `uv run --locked pytest -v` from `apps/downloader` for the Python suite. Use a disposable PostgreSQL service for fixtures and the existing Chrome staging smoke for real export. Exercise queueing, stalled AI, ready arrivals during drag and text edit, failure with unaffected ready layers, skipped slot, disconnect and reconnect, cross-tab prompts, undo, and partial export.
- [ ] Verify the migration on an existing revision and a clean database. Confirm the generation flow stays usable with an older worker or web during a rolling update. Record browser, viewport, and provider coverage in the verification document and commit it with the smoke changes.
