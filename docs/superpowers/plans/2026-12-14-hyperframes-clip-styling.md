# HyperFrames Clip Styling Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal**

Give analyzed candidates a style recommendation and apply editable, registry-derived HyperFrames treatments to their actual footage in preview and MP4 export.

**Architecture**

Store typed style settings in the existing version 3 edit spec and write one undoable command per application. Prepare a trusted browser-local HyperFrames composition with the existing pinned runtime and registry-derived GSAP timelines, then sample it by output time from both the preview and the existing Canvas/WebCodecs exporter. Keep cue and frame geometry in separate modules and send plain frame values to the compositor.

**Tech stack**

TypeScript, Next.js, React, HyperFrames 0.10.35 and bundled GSAP 3.14.2, Canvas, Mediabunny/WebCodecs, Vitest.

**Spec**

[Approved HyperFrames clip styling design](../specs/2026-12-14-hyperframes-clip-styling-design.md)

## Global constraints

- Use the registry sources pinned in the spec. Preserve applicable attribution and modified-file notices. Load code, fonts, and textures locally.
- Keep the normal owner-scoped clip routes, candidate ranking, source ranges, and audio mix in the workflow. Style availability follows candidate edit access, including with `HYPERFRAMES_ENABLED=false`.
- Present Word Highlight, Word Wipe, Editorial Emphasis, Layar penuh, Device Frame with browser and phone variants, Sketched Frame, and Camcorder. Include Efek film and Label pembicara.
- Preview and export sample the same style at the same timeline time, including after trim, split, moves, and seeks beyond thirty seconds.

## Review focus

- Older or malformed edit JSON must still open. A valid applied style must survive a trim, playback, autosave, and reload.
- A candidate-based direct editor URL must get the same recommendation as the results card. Generated clips and owner authorization follow their existing paths.
- A backwards seek, or speech after a split past 30 seconds, must produce the matching caption motion and viewfinder timecode. Device fit must show all source edges.
- A canceled or failed style audition must leave the saved spec and playhead recoverable. A failed styled export must surface the error before download.
- An ordinary clip and a styled clip must both export through the existing encoder. A styled clip must keep its source audio in sync after cuts.

## File structure

| Area | Files and responsibility |
| --- | --- |
| Edit contract | `packages/engine/src/clipStyle.ts` defines preset IDs, recommendation, validated settings, and defaults. `packages/engine/src/timeline/{types,normalize,commands}.ts` persists styles and applies reset or replacement as one command. |
| Candidate handoff | `apps/web/lib/{clips,clipTypes}.ts` supplies the candidate hook and recommendation. `apps/web/components/CandidateList.tsx` shows the recommendation. |
| HyperFrames composition | `apps/web/lib/clipStyle/{runtime,motion}.ts` provisions the local seekable runtime, maps motion cues, and exposes frame state. `packages/hyperframes/scripts/copy-web-clip-runtime.mjs` copies the pinned browser binaries. `packages/hyperframes/assets/clip-styles/` carries source and license information. |
| Compositor | `packages/engine/src/clipStyleCanvas.ts` calculates frame apertures and draws frames, film, and text. `packages/engine/src/compositor.ts` applies that state to existing visual and caption layers. |
| Editor and exporter | `apps/web/components/editor/{ClipStylePanel,TimelinePreview}.tsx`, `apps/web/components/ClipEditor.tsx`, and `apps/web/lib/browserExport.ts` coordinate the audition, history, style errors, playback, and export. |

## Task 1 — Persist the clip style and recommend a preset

**Interfaces**

- `recommendClipStyle(title: string, hook: string): ClipStylePresetId` chooses Word Wipe for instructional cues, Word Highlight for emphasis cues, and Editorial Emphasis otherwise.
- `createClipStyle(presetId: ClipStylePresetId | null, hook: string): ClipStyle`, `normalizeClipStyle(value: unknown): ClipStyle | undefined`, and the `setClipStyle` timeline command provide defaults, validate persisted JSON, and replace the style in one edit. Style data includes a frame choice and fit, hook copy and duration, motion switches, film, and speaker name/role and timing.
- `ClipEditorPayload.clip.styleSuggestion` supplies the candidate hook and preset ID. Compute both result-card and editor suggestions through the same function.

- [x] Verify recommendations, the three-second hook default, malformed-input normalization, and style retention after a trim command.
- [x] Render **Saran gaya** on candidate cards and use the same suggestion when loading the editor.
- [x] Verify that an applied style survives an owner-scoped PostgreSQL save and reload. Keep generated clips on their existing path.

## Task 2 — Seek and composite the footage treatments

**Interfaces**

- `createClipStyleSampler(style: ClipStyle, spec: EditSpecV3, words: TranscriptWord[], signal?: AbortSignal): Promise<ClipStyleSampler>` creates a trusted runtime for an edit snapshot. `frameAt(outputTime: number): ClipStyleFrame` seeks the registered timeline and exposes frame fit and geometry, text and per-word motion, zoom, and film phase. `dispose()` releases the runtime.
- `drawTimelineComposite` accepts the optional `ClipStyleFrame` after transition state. The existing call without that argument retains its base rendering behavior.

- [x] Verify portrait and landscape apertures, contain fit inside the phone mask, and separation between captions and video overlays.
- [x] Prepare the pinned HyperFrames and GSAP scripts, source notices, and license for dev and build. Run the packaged code in a separate document.
- [x] Implement the registry-derived motion and frames. Verify readiness, seeking into a timeline gap, a repeat seek, and a motion cue past 30 seconds in Chrome.

## Task 3 — Connect the style panel, preview, and verified export

**Interfaces**

- `ClipStylePanel` receives candidate metadata, the applied style, provisional settings, and callbacks for preview, cancel, apply, and reset. `ReadyClipEditor` owns the provisional settings and saved history. Export always reads the applied spec.
- Preview creates and disposes one sampler for the effective preview style. Export creates an independent sampler once for its snapshot and releases it on completion or failure.

- [x] Connect the panel to the existing editor and its undo history. Restore the playhead on cancel, pause export while a preview is active, and allow recovery when a style fails to load.
- [x] Sample the applied style in the browser exporter with the existing audio mix. Surface a style error before offering a download.
- [x] Verify all frame choices, apply, cancel, undo, redo, reload, a forced runtime error and retry, and the narrow layout in Chrome with a trimmed, split fixture containing timed audio. Verify the owner save separately against PostgreSQL.
- [x] Probe the downloaded MP4 with FFprobe. The fixture produced 1,020 H.264 frames at 1080 × 1920 over 34 seconds with AAC audio. Early and late speech windows aligned with the edited source within one 8 kHz sample.
- [x] Run the full verification against the source tree based on `origin/main`. Vitest passed 584 tests across 92 files, and the workspace typecheck passed. Next.js compiled the production app and generated all 11 static pages. The standalone server started and served the packaged runtime and fonts after using directory junctions for local Windows packaging.
