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

- [ ] Add engine tests proving an advisory recommendation, the three-second hook default, malformed-input normalization, and style retention after a trim command. Add a candidate-card and clip-load assertion for the same recommendation.
- [ ] Run `bun run test packages/engine/test/clipStyle.test.ts apps/web/test/CandidateList.test.tsx apps/web/test/clips.test.ts`. Expect the new behavior assertions to fail before implementation.
- [ ] Implement the interfaces and render **Saran gaya** on result cards. Keep generation-specific payloads free of candidate suggestions.
- [ ] Rerun the focused tests and commit the contract and candidate handoff.

## Task 2 — Seek and composite the footage treatments

**Interfaces**

- `createClipStyleSampler(style: ClipStyle, spec: EditSpecV3, words: TranscriptWord[], signal?: AbortSignal): Promise<ClipStyleSampler>` creates a trusted runtime for an edit snapshot. `frameAt(outputTime: number): ClipStyleFrame` seeks the registered timeline and exposes frame fit and geometry, text and per-word motion, zoom, and film phase. `dispose()` releases the runtime.
- `drawTimelineComposite` accepts the optional `ClipStyleFrame` after transition state. The existing call without that argument retains its base rendering behavior.

- [ ] Test selected aperture bounds for portrait and landscape, `contain` for a wide source, and the use of per-word and film motion at sampled timestamps. Check source and license notices for each registry recipe.
- [ ] Add runtime asset preparation to browser dev and build. Copy the same HyperFrames IIFE and GSAP distribution used by the pinned renderer. Execute only packaged code in an isolated document, with user text remaining data.
- [ ] Create the registry-derived timelines for captions and opening hook, the inset and framing treatments, film texture, and speaker label. Normalize effect sampling to output frames and keep sample values stable after backwards seeks. Composite frame geometry with the primary footage and keep text readable over it.
- [ ] Run the focused compositor tests and use local Chromium with the pinned runtime to verify readiness, a repeat seek, and a motion cue after thirty seconds. Commit the runtime and drawing code.

## Task 3 — Connect the style panel, preview, and verified export

**Interfaces**

- `ClipStylePanel` receives candidate metadata, the applied style, provisional settings, and callbacks for preview, cancel, apply, and reset. `ReadyClipEditor` owns the provisional settings and saved history. Export always reads the applied spec.
- Preview creates and disposes one sampler for the effective preview style. Export creates an independent sampler once for its snapshot and releases it on completion or failure.

- [ ] Test panel controls, cancel/apply behavior, error recovery, and a styled export applying frame state at each scheduled timestamp. Assert the default exporter and generated editor still work.
- [ ] Connect the inspector and audition to the existing player and undoable edit. Restore the playhead on cancel, disable export during an audition, and show a recoverable style error when needed.
- [ ] Connect the sampler to the browser exporter, preserving the existing audio path. An unavailable style must fail before a download is presented.
- [ ] Run `bun run test` and `bun run typecheck`. Verify the normal project and clip routes with an isolated fixture containing timed speech and real A/V. Use Chromium to apply, cancel, undo, reload, and export on desktop and verify the controls on a narrow viewport. Probe the downloaded MP4 with FFprobe and compare sampled frames to preview before and after a trim and a seek past thirty seconds.
- [ ] Commit the UI and integrated export after verification.
