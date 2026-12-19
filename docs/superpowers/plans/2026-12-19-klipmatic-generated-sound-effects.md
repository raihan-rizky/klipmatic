# Klipmatic Generated Sound Effects Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let Luna select bundled sound effects and make the cues editable, audible in preview, and present in exported MP4s.

**Architecture:** Extend the existing version 1 composition with a sound layer whose source is a catalog ID. The existing worker stream plans cues and the browser uses one frame-to-sample mix for preview and export. Browser save verifies the audio track against the frozen composition.

**Tech Stack:** TypeScript, React, Next.js, Python worker, Web Audio, Mediabunny, Vitest, pytest.

**Spec:** [Generated sound effects design](../specs/2026-12-19-klipmatic-generated-sound-effects-design.md)

## Global Constraints

- The library includes at least 100 distinct effects available to Luna and in the editor. Start with 147 bundled WAV files and preserve their IDs.
- Sound effects is on by default for a new generation. The existing generation request carries the choice and an optional sound plan. A moment with no match stays quiet.
- Reserve capacity for up to 12 sound layers per composition alongside the existing visual layer limit of 48. Each cue occupies at least one timeline frame. Shorter sounds play their actual samples within that frame.
- Sound sources resolve through catalog IDs to same-origin bundled WAV files. Reuse H.264 and AAC for browser export and use video-only output for silent snapshots.
- Preserve editor autosave and undo, partial generation, output validation, and frozen export retries. Keep existing workspace edits out of implementation commits unless they are part of this feature.

## Review Focus

- A sub-frame Click must still appear and play for its original sample length.
- An unrecognized sound ID must leave a visual scene usable.
- A scene or cue deleted during generation must stay deleted after resume.
- A muted group or a trim past the sound's samples must qualify for a video-only export.
- A frozen audible export must reject a silent upload and keep its original cue timing after later editor changes.

## Task 1 — Catalog and composition

**Files:** `packages/hyperframes/assets/original-sounds.json`, `packages/hyperframes/src/sound-catalog.ts`, `packages/hyperframes/src/layers.ts`, visual layer renderers and scene transitions, `apps/web/lib/builtinMedia.ts`, `apps/web/lib/hyperframes/layers.ts`, `packages/hyperframes/test/layer-sounds.test.ts`.

**Interfaces:** `SOUND_CATALOG`, `getSoundEffect(id)`, `makeSoundLayer(id, soundId, start, frames, fps)`, `SoundLayer` with `kind: 'sound'`, `soundId`, `sourceOffset` in frames, and `volume` in `0..1`. Use the shared `hidden` flag for mute and `MAX_SOUND_LAYERS = 12` for capacity.

- [x] Add assertions that `SOUND_CATALOG.length === 147`, the existing `builtin:sfx:click` resolves, an unknown ID throws on parsing, and 48 visual plus 12 sound layers parse together.
- [x] Run `node_modules/.bin/vitest.exe run packages/hyperframes/test/layer-sounds.test.ts` and verify the new contract test fails before implementation.
- [x] Join the four original entries and the imported catalog, expose them through the clip media library, and implement sound construction and parsing. Count visual and sound layers independently on save and exclude sound rows from visual drawing and target selection.
- [x] Run the sound contract tests and existing layer, built-in media, and canvas tests. Expect a passing visual and sound contract.

## Task 2 — Generation and checkpointing

**Files:** `apps/web/lib/hyperframes/{types,validation,layers}.ts`, `apps/web/components/hyperframes/PromptComposer.tsx`, `apps/downloader/app/hyperframes/{sound_cues,layer_generation}.py`, `apps/downloader/Dockerfile`, `apps/downloader/tests/test_sound_cues.py`.

**Interfaces:** `HyperframeDraft.soundEffects?: boolean`, captured as `LayerRun.soundEffects` for full generation. Process a `sounds` record with `cues` containing `soundId`, `at` (percentage from 0 up to but excluding 100), and `sceneId` for storyboard scenes. `plan_sound_cues(cues, output, storyboard)` creates stable IDs and snapshots an accepted sound plan. Resolve a cue when its scene is ready, or when a preset composition is ready.

- [x] Add worker tests for an unknown catalog ID, sub-frame duration, duplicate cue, cue at the last frame, empty cue plan, and a touched cue after resume. Assert that fixture generations use one Luna stream and that visual output completes with no sound plan.
- [x] Run the worker sound tests and verify the new behavior fails before implementation.
- [x] Pass the saved toggle to the existing Luna request, supply the catalog, and process the optional sound record. Store accepted cues on the leased run and reuse the saved plan on resume. Keep the visual slot and sound budgets independent. Copy the same catalog data into the worker image.
- [x] Run the worker sound, storyboard, and layer stream tests. Run the web draft and editor generation tests. Expect prior visual-only streams and new sound plans to pass.

## Task 3 — Cue editing and preview

**Files:** `apps/web/components/hyperframes/{AddLayerForm,HyperframeEditor,LayerBoard,LayerInspector,LayerTimeline}.tsx`, `layerTimelineState.ts`, `layerEditor.module.css`, `useLayerSoundPlayback.ts`, `apps/web/lib/hyperframes/layerAudio.ts`, `packages/hyperframes/src/layer-audio.ts`, and focused editor and audio tests.

**Interfaces:** `getLayerSoundSegments(scene)` returns sample ranges and source offsets at 48 kHz. `mixLayerAudio(scene, signal)` loads the WAVs referenced by those ranges and produces an `AudioBuffer` or `null`. Player start takes the current frame and an end frame. The inspector edits sound layers through the current document change handler.

- [x] Add tests for category search and insertion, left trim advancing `sourceOffset`, moving a cue preserving its source offset, group mute, and mixed sample values for overlapping cues.
- [x] Run the tests and verify the sound editor and mix behavior fail before implementation.
- [x] Add the searchable catalog picker, timing and mute properties, and cue rows. Use the shared mix in the existing transport and stop it on pause, seek, or teardown. Use the audio clock to advance the frame during audible playback.
- [x] Run the audio and HyperFrames editor tests. Verify the controls on a narrow layout through the normal editor or a fixture when the environment allows it.

## Task 4 — Audible MP4 and staged validation

**Files:** `apps/web/components/hyperframes/useBrowserLayerExport.ts`, `apps/web/lib/hyperframes/{browserLayerExports,browserLayerUpload,encodeLayers,layerEncodeRuntime}.ts`, and the existing browser export and upload tests.

**Interfaces:** `hasLayerAudio(scene)` derives audio presence from the same sample ranges used for mixing. `probeLayerMp4(input, output, withAudio = false)` validates AVC and the expected AAC track, and returns measured `hasAudio`.

- [x] Add assertions for audible capability checks, silent and audible upload acceptance, rejection of a silent file for an audible snapshot, and snapshot audio isolation after edits.
- [x] Run the browser upload and render tests to see the new track expectations fail before implementation.
- [x] Detect audio before encoding. Use the main-thread canvas path for audible snapshots, pass the mix to the existing browser MP4 sink, and keep silent snapshots eligible for the worker. Validate actual AAC and duration at save while retaining existing frame and ownership checks.
- [x] Run the focused export tests, web type checking, and worker checks. Encode a local fixture when browser codecs are available and compare decoded audio timing with its cue frame.
