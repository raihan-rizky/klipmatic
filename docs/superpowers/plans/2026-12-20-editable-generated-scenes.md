# Editable Generated Scenes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move and resize generated layers on the preview, snap their timing to cuts, then edit a placed scene inside a footage timeline.

**Architecture:** Share generated-scene gestures and rendering between the two editors. For footage, pin an immutable source and its images to the destination clip. Keep each placement's edited composition in the parent's versioned edit specification so parent undo, local recovery and export see the same edit.

**Tech Stack:** React, Next.js, TypeScript, PostgreSQL, private object storage, the existing Hyperframes canvas, Web Audio, WebCodecs, Vitest and Chromium.

**Spec:** [Approved editable generated scenes design](../specs/2026-12-20-editable-generated-scenes-design.md)

## Global Constraints

- Verify the standalone controls before starting footage integration.
- Corner scaling is proportional about the opposite corner. Scale the text box, type size and fitted-text minimum together within the existing limits.
- Snap defaults on. Use the nearest reachable cut within eight CSS pixels at the current zoom. The earlier frame wins a tie. Layer ranges use an inclusive start and exclusive end.
- One completed gesture creates one undo entry in its active workspace. Each placement owns its edits. Existing manual permissions, track locks, version checks and MP4-only clips remain supported.
- Render the exact placement and its audible interval in parent preview and export. Keep selection handles and guides in the editor overlay.

## Review Focus

- An animated child of a scaled and translated group must stay under the pointer at different viewport sizes. Covered or clipped children must resolve in paint order (task 1).
- A new sibling arriving mid-drag must survive commit and undo. A conflicting target or cut change must cancel the gesture (task 2).
- Retrying insertion, deleting the original project or changing the source revision must not substitute a different image or composition (task 3).
- Two placements and both halves of a split need independent subsequent edits after save, reload and undo (task 4).
- A trimmed placement with a sound at a cut must show the correct frame and play that cue once in playback and the encoded file (tasks 5 and 6).

---

All paths are relative to the repository root. Run each task's named suites with `node node_modules/vitest/vitest.mjs run <suite paths> --maxWorkers=2 --minWorkers=1`. The current checkout includes ongoing changes to the editor and save paths. Record their starting diff, exercise that working baseline, and stage only this task's hunks in previously edited files. Inspect the staged diff before each commit.

## Milestone 1 · Direct layer editing

### Task 1 · Select, move and scale what the preview draws

**Files:** Create `packages/hyperframes/src/layer-canvas-geometry.ts` and `apps/web/components/hyperframes/LayerCanvasSelection.tsx`. Update `packages/hyperframes/src/layer-canvas.ts`, `apps/web/components/hyperframes/LayerCanvas.tsx`, `LayerBoard.tsx` and `layerEditor.module.css` in the same component directory. Tests belong in `packages/hyperframes/test/layer-canvas.test.ts` and `apps/web/test/LayerCanvasSelection.test.tsx`.

**Interfaces:** Expose `hitAt(point, expandedGroupIds)` and `boundsFor(id)` on geometry for the displayed renderer frame. Coordinates are output pixels. A hit identifies the selected item and the inverse transform into its parent's space. The selection overlay emits a transient composition change and a single commit callback. The standalone host applies changed fields to the latest scene through `useLayerEditor.edit`.

- [ ] Write tests for a collapsed group, double-click expansion, an expanded child under a wipe, loss of pointer capture and proportional text resizing. For a 1080-wide output shown at 360 CSS pixels inside a group scaled by two, assert `expect(after.x - before.x).toBeCloseTo(1 / 30)` for a 24-pixel drag. Assert the opposite corner stays fixed and `expect(commit).toHaveBeenCalledTimes(1)`.
- [ ] Run both suites and observe failures for missing hit geometry and corner handles.
- [ ] Share visibility, paint order, group/effect transforms and clip bounds with the frame renderer. Convert the pointer using the displayed canvas rectangle. Scale group transforms or layer fields within their model limits. Reuse prepared images and fonts for transient draws. Synchronize selection with the inspector and timeline, preserve numeric/touch entry, and honor manual editing permissions.
- [ ] Rerun both suites. Compare a frame with and without a selection overlay and require identical canvas pixels.
- [ ] Commit the preview interaction and its tests by path.

### Task 2 · Move and trim layers against marked cuts

**Files:** Update `apps/web/components/hyperframes/layerTimelineState.ts`, `LayerTimeline.tsx`, `LayerBoard.tsx` and `layerEditor.module.css` beside it. Reuse `packages/hyperframes/src/scene-transitions.ts`. Extend `apps/web/test/HyperframeLayerControls.test.tsx` and `apps/web/test/useLayerEditor.test.tsx`.

**Interface:** Add `previewLayerTiming(scene, id, handle, proposedFrame, cutFrames, pixelsPerFrame, snap)`, returning the changed item ranges, sound offset where applicable, and `snappedFrame: number | null`. The handle is body, start or end. For a body drag the proposed frame is its start. Accept additional host cut frames for task 6.

- [ ] Test a 20-frame body with proposed start 39 at four CSS pixels per frame and cut 60. Assert `expect([start, end, snappedFrame]).toEqual([40, 60, 60])`. Cover edge trims, ties, snapping off, the eight-pixel boundary, bounded children, whole groups with pending members, and move versus trim of a sound. Simulate an unrelated arrival followed by undo and a conflicting cut move followed by release.
- [ ] Run both suites and observe the new move and cut assertions fail.
- [ ] Resolve and freeze actual cut frames at pointer-down. Clamp candidate ranges, snap the grabbed edge or either body edge, and display the frame guide. Implement the snap switch, selection on click and single-frame keyboard adjustments. Commit against current fields on release. Reuse group-shift and sound-offset rules, including cancellation on Escape, capture loss or conflict.
- [ ] Rerun both suites. In local Chromium use a generated scene on the normal editor route. Move and resize a title, snap it to the frame-60 cut, undo, reload and export. Compare decoded frames 59 and 60 with the corresponding previews. Exercise expanded and collapsed groups and a narrow touch viewport.
- [ ] Commit the verified standalone milestone by path.

## Milestone 2 · Editable placements in footage

### Task 3 · Pin an exact, owned scene source to a footage clip

**Files:** Add `packages/db/migrations/0023_clip_scene_sources.sql`, definitions in `packages/db/src/schema.ts`, the migration check in `packages/db/migrate.sh` and policies in `packages/db/sql/900_rls.sql`. Add `apps/web/lib/clipSceneSources.ts`, `apps/web/app/api/clips/[id]/scene-sources/route.ts` and `apps/web/app/api/clips/[id]/scene-sources/[sourceId]/images/[assetId]/route.ts`. Reuse `apps/web/lib/hyperframes/layerAssets.ts`, `mediaDelivery.ts` under `apps/web/lib` and the existing artifact cleanup queue. Test in `apps/web/test/clipSceneSources.test.ts` and `packages/db/test/clipSceneSources.test.ts`.

**Interfaces:** GET lists the owner's eligible revisions and layer exports for the destination clip. POST accepts the source kind, ID, optional scene group and request key. It returns `{ sourceId, document, inFrame, outFrame, images }`, with image URLs scoped to the destination pin. A revision uses its currently published ready content. A layer export uses the recorded export snapshot. A named group supplies the placement interval within that full document.

- [ ] Test two identical requests and assert `expect(retry.sourceId).toBe(first.sourceId)`. Exercise a changed revision, a cross-owner request, a flattened legacy export, a storage failure halfway through copying two images, and reading a placed image after its original project is deleted.
- [ ] Run the two suites against the local test database and storage harness. Verify the new pin/retention cases fail before the migration.
- [ ] Store the validated baseline and retained-input manifest under the destination clip. Copy referenced private images under destination-owned keys, stage objects for cleanup and publish the complete pin atomically. Give the request key a per-clip uniqueness constraint and bind it to the selected source. Release retained objects when the destination clip is deleted. Verify source and destination ownership, manual access, ready visual content and the selected interval. Enable legacy editing only for a provable exact layer snapshot.
- [ ] Rerun the new suites and `apps/web/test/hyperframesTimeline.test.ts`. Apply the migration twice on the disposable development database and verify existing footage still loads.
- [ ] Commit source pinning, its routes and its migration by path.

### Task 4 · Give each placement its own editable document and parent history

**Files:** Update `packages/engine/src/timeline/{types,normalize,commands,mapping}.ts`, `packages/engine/package.json` and the pure layers export in `packages/hyperframes/package.json`. Update `apps/web/lib/{clipTypes,clips,mediaAssets}.ts` and `apps/web/lib/hyperframes/editor.ts`. Use the existing versioned writer in `apps/web/lib/clipEditWrites.ts`. Extend `packages/engine/test/timelineCommands.test.ts`, `timelineNormalize.test.ts` beside it, and `apps/web/test/clips.test.ts`.

**Interfaces:** Add optional `EditSpecV3.timeline.scenePlacements`, keyed by placement ID, with values `{ sourceId: string, document: Composition }`. The placement ID acts as the virtual video asset ID for that visual clip and its linked audio. Source pins supply authorized media and dimensions. Add `insertScenePlacement` and `setPlacementScene` timeline commands. Both feed the existing parent history.

- [ ] Place one pin twice. After a title edit, assert `expect([title(first), title(second), title(pin)]).toEqual(['New', 'Original', 'Original'])`. Split the first placement and verify independent left and right documents and the correct linked audio ranges. Exercise duplicate, undo, redo, stale saves, locked tracks, legacy V3 and a recovered local draft.
- [ ] Run the three suites and observe failure for virtual-asset normalization and placement isolation.
- [ ] Resolve authorized pins before normalization. Add virtual entries to the timeline context, validate compositions with `parseComposition` and verify pinned dimensions, fps, duration and retained image IDs. Resolve ordinary media references from tracks separately from nested images. Insert visual and linked sound using parent insertion rules. Fork placement IDs for independently edited duplicates and splits. Save using the existing expected edit version and restore virtual entries on both candidate and generated-origin reads.
- [ ] Rerun the suites plus `apps/web/test/useEditorAutosave.test.tsx`. Round-trip both media kinds together through the normal clip read/write routes.
- [ ] Commit the placement model and persistence by path.

### Task 5 · Composite and play the edited placement in the parent cut

**Files:** Add `apps/web/lib/scenePlacementMedia.ts`. Update `apps/web/lib/browserExport.ts`, `apps/web/components/editor/TimelinePreview.tsx` and `timelinePlayback.ts` beside it. Reuse `packages/hyperframes/src/layer-canvas-media.ts`, `layer-canvas.ts`, `layer-audio.ts` beside it, and `apps/web/lib/hyperframes/layerAudio.ts`. Extend `apps/web/test/browserExport.test.ts` and `apps/web/test/timelinePlayback.test.ts`.

**Interface:** `openScenePlacement(document, images, signal): Promise<ExportAssetSource>` supplies `frameAt(sourceTime)`, `readAudio(start, end)` and `close()`. Use that same scene frame and audio mapping in preview. Cache prepared inputs per document version and release them on replacement or cancellation.

- [ ] Test parent start 4 s and source in-point 1 s at 30 fps. At parent time 4.5 s assert `expect(sceneFrame).toBe(45)`. Include overlapping footage/music, a clipped cue, muted linked audio, a missing image and a stale rendered proxy. Assert the cue enters the mix once and that the parent cut positions survive the edit.
- [ ] Run both suites and observe failure for the virtual source.
- [ ] Feed the scene's canvas through the existing parent's crop, fit, transition and stacking path. Use the existing sound sampler for trimmed source ranges. Obtain audible samples only through the parent's audio schedule. Route media failures to retry before export. Use a proxy only when it represents this exact edited version.
- [ ] Rerun both suites and `apps/web/test/layerMp4Audio.test.ts`. Check the first and last frame of trimmed ranges at scene and footage cuts.
- [ ] Commit preview and export integration by path.

### Task 6 · Expand, edit and close a scene in a real footage project

**Files:** Add `apps/web/components/editor/ScenePlacementEditor.tsx`. Update `apps/web/components/ClipEditor.tsx`, and `MediaLibrary.tsx`, `TimelineEditor.tsx`, `TimelineTrack.tsx`, `TimelinePreview.tsx` in `apps/web/components/editor`. Compose the first milestone's overlay, timeline controls and manual inspector. Add `apps/web/test/ScenePlacementEditor.test.tsx` and a local Chromium regression in `apps/web/scripts/verify-scene-placements.mjs`.

**Interface:** The footage host owns the open placement ID. The inline editor receives its current composition, parent-to-scene frame mapping, visible parent cuts and a commit callback dispatching `setPlacementScene`. Opening, closing and transient previews are view state. Each completed manual change is one parent edit.

- [ ] Test **Add generated scene** on a footage-origin clip. Open a placement under the playhead and assert `expect(parentTime).toBe(4.5)`. Opening one elsewhere seeks to its first visible frame. Verify layer rows, keyboard entry, focus return, zoom, nested text/transform/timing edits, parent cut snapping, locking and undo after **Done**.
- [ ] Run the new suite and observe failures at the normal library and timeline entry points.
- [ ] Insert the pinned source at the playhead. Expand rows beneath the chosen clip on double-click or **Edit scene**. For an existing generated video with an exact layer snapshot, convert its selected occurrence on the first committed edit, retaining its clip ID, in/out points, transforms, transitions and linked sound. Check this conversion and undo alongside the MP4-only playback case. Map hit tests through the actual parent placement geometry, expose visible footage cuts inside the trimmed interval and bind edits to parent history. Preserve surrounding tracks, playback and current zoom. Present retry for unavailable retained inputs.
- [ ] Run the new suite and all named regression suites. Against a disposable local project, run `node apps/web/scripts/verify-scene-placements.mjs --base-url http://localhost:3000` with real footage, two uses of an opener, an image and a timed cue. The script must exercise the production editor entry points, decode the exported MP4, compare boundary frames and verify the single audible onset. Reopen the project and check both placements and the original. Run the web and affected package typechecks.
- [ ] Commit the verified footage editor integration by path.
