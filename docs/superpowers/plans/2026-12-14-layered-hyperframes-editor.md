# Layered Hyperframes Editor Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans for native execution or superpowers:subagent-driven-development for delegated execution. Steps use checkbox syntax for tracking.

**Goal** Let owners edit or prompt individual layers as they arrive, apply or group reusable styles, and manually render and save exactly the composition they chose.

**Architecture** Store a frame-based working composition next to each Hyperframes revision. Share a deterministic DOM renderer between browser preview and the isolated Hyperframes service. The generation worker commits each validated provider record and the export worker accepts only explicit owner-authorized snapshots.

**Tech stack** Next.js, React, PostgreSQL, Bun, Python, 9Router, HyperFrames 0.10.35, and existing object storage.

**Spec** [Progressive layer editing and manual rendering](../specs/2026-12-14-hyperframes-manual-render-and-saved-videos-design.md)

## Global constraints

- Preserve portrait, landscape, and square output at 30 fps with 10, 15, or 30 second project durations.
- Pending source, preview, style, and autosave operations produce no MP4 jobs. The explicit render request captures the editor's ready state including unsaved changes. Earlier renders are immutable.
- Retain original Hyperframes and conventional clip URLs. Apply paths and migrations use the existing PostgreSQL and object-storage services.
- Preserve existing brand direction with energy 2, rhythm 2, and motion 1. The preview gets the largest area, the timeline aligns with its frame scale, and lime identifies the primary action. Keep one prompt visible while lazy preview, inspector, and gallery modules load. Use local, app-authored visual samples from the approved recipes.

## Review focus

- A ready layer arrives before a slow following record and an edit made during that delay survives.
- A late prompt result cannot overwrite a newer prompt, manual change, or removed target.
- A manual export includes dirty visible edits and excludes layers still in transit or pending.
- Switching the same style between flat timeline rows and an editable group produces the same frame.
- Another account cannot fetch layers, authorize an export, or retrieve a saved MP4.

## Task 1. Composition and style runtime

**Files** `packages/hyperframes/src/layers.ts`, `layer-styles.ts`, `layer-runtime.ts`, `layer-bundle.ts`, and `packages/hyperframes/test/layers.test.ts`.

- [ ] Add tests for frame limits, safe typed input, flattening versus grouping, and deterministic frame output across seeking.
- [ ] Implement `parseComposition(value: unknown): Composition`. The scene contains output, ordered visual layers, and groups. The same `mountComposition(host, scene, assetUrls)` function controls preview and the render bundle, with time passed as integer frames.
- [ ] Adapt named, version-pinned style recipes and license notices. `createLayerStyle(id, output, start, presentation)` returns the layers and group with stable slot IDs. Single effects attach by target ID.
- [ ] Run the package tests and commit.

## Task 2. Persistence and progressive generation

**Files** `packages/db/migrations/0008_hyperframe_layers.sql`, migration runners and RLS, `apps/web/lib/hyperframes/layers.ts`, project and revision routes, `apps/downloader/app/hyperframes/layer_generation.py`, and the existing generation and lease modules.

- [ ] Add a delayed-response test that verifies accepted records before stream completion. Exercise truncation, replay and replacement races. Add route or database tests for stale user versions and owner boundaries.
- [ ] Store working documents with an edit version, a delivery sequence, pending rows, and targeted proposals. Keep accepted image objects in owner-scoped durable snapshots. Use one transaction per accepted layer and the existing job notifications to wake the browser, with polling as a fallback.
- [ ] Use the typed layer format for new full and scoped prompts. Accept a plan record and individual layer records. Publish valid slots in arrival order and reconcile author edits by stable ID. Targeted prompt results compare their expected original layer and latest request before replacement. Incomplete work remains available for explicit retry.
- [ ] Run generation and migration tests and commit.

## Task 3. Explicit render and saved videos

**Files** `apps/web/lib/hyperframes/exports.ts`, layered routes, `apps/hyperframes-worker/src/coordinator.ts`, export worker, conventional clip and media paths, and browser export.

- [ ] Test that validation and generation enqueue no encoding and that a duplicated explicit request creates one job. Test export isolation, legacy validation cutover, staged upload integrity, and the exact authored snapshot.
- [ ] Store immutable export requests and frame data. Queue an export attempt only after the owner requests it. The worker verifies the request, the assets, and the bundle before rendering and checks the resulting MP4 before publishing it.
- [ ] Wire saved-video listing, range playback, download, and exact export-to-clip/append actions. Expose the existing browser encoder's completed bytes to the conventional Hyperframes editor and finalize staged uploads idempotently.
- [ ] Run the worker, media, and export tests and commit.

## Task 4. Editor and local acceptance

**Files** `apps/web/components/hyperframes`, `apps/web/app/editor`, gallery/preview modules and the conventional clip export controls.

- [ ] Exercise the delayed preview, appearance and editing of a ready row while others are pending, targeted and new-layer prompts, separate and grouped views, and saving the exact ready MP4.
- [ ] Wire the existing prompt layout to the lazy preview, timeline, selected layer controls, persisted edits and undo. Preserve selection and playhead on job notifications. Add the style source links and saved-video shelf. Mark current capability in Indonesian near each actionable control.
- [ ] Run browser and repository tests including desktop and narrow widths. Check keyboard/focus, loading and error states, scoped edits, media delivery, preview/MP4 parity, and an existing clip URL.
- [ ] Review the branch and run the Antislop delivery gate. Integrate the latest remote `main`, push without force, and verify the published commit.
