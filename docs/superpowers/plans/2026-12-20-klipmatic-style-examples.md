# Klipmatic style examples implementation plan

## Source-film revision

1. Match the 132 Doorless source IDs and two featured Lemo IDs. Import verified upstream media with its timing and framing. Record source digests, poster frames, credits and original names.
2. Size the selected preview from its media, search by either name and retain explicit play, retry, keyboard access and Apply. Give the planner a subject-independent treatment, palette and supported font for each style.
3. Compare decoded output to every reference frame, test search and Apply through the editor, and exercise desktop and touch playback. Verify the release through the existing pipeline.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver a distinct, playable example for every motion profile in the production Styles picker.

**Architecture:** Author illustrated subjects and motion in a build-time catalog. Validate each Klipmatic composition, render it with the editor's layer renderer, then supply a poster and silent MP4 to one selected-profile player.

**Tech Stack:** TypeScript, React, Chromium, Klipmatic layer compositions, H.264 and WebP.

**Spec:** [Real examples for the Klipmatic Styles picker](../specs/2026-12-20-klipmatic-style-examples-design.md)

## Global constraints

- Cover the 132 catalog IDs and two featured motion IDs. Follow the individual subjects and actions in the design.
- Use a valid ten-second, 1080 × 1920 composition at 30 fps. Deliver the first 150 frames at 432 × 768. The poster is an identified frame of that render.
- Keep each composition within the five-image and 48-visual-layer limits. Use original or cleared art and Indonesian descriptions.
- Serve revisioned media from the web app. Loading the list, selecting, playing and applying are separate operations.

## Review focus

- Switching styles mid-play or closing the dialog must dispose of the previous player.
- Media failures must leave a description, retry and usable Apply control.
- Browsing must only fetch the selected poster. Video loads on explicit play.
- Labels, subjects and transitions must read at 168 CSS pixels and on mobile.
- Poster, ID and clip must correspond across every category, including the two featured choices.

### Task 1. Author and render the catalog

Files belong in `packages/hyperframes/scripts/style-examples/` for authoring and rendering, `apps/web/public/style-examples/` for the media, and `packages/hyperframes/assets/style-examples.json` for the generated playback metadata.

- [x] Check that the manifest ID set equals the selectable profile set and that every record has its own nonempty Indonesian description, valid poster frame and media paths.
- [x] Build scenes by profile ID using shared art and layout helpers. Implement the two timed mascot storyboards and the other 132 specific subjects and actions. Keep category-specific compositions and original art in focused modules.
- [x] For each scene, validate with `parseComposition`, prepare its media and draw frames 0–149 with `createLayerCanvasRenderer`. Encode the scaled canvas as a silent MP4. Derive the poster from a signature frame.
- [x] Decode and inspect the clips and contact sheets, fix unreadable labels, weak action or mismatched art, and run the catalog check again.

### Task 2. Wire playback into Styles

Modify `apps/web/components/hyperframes/MotionStyleSample.tsx` and `hyperframes.module.css`. Add focused coverage alongside `apps/web/test/HyperframeStyleGallery.test.tsx`.

- [x] Assert the selected poster appears on selection, no video source is mounted before play, and playback failures preserve the selected ID.
- [x] Key the player by profile ID. Implement play, pause, resume, replay, poster failure and retry. Use a real button, an accessible Indonesian description and inline muted playback.
- [x] Verify early and late media events, selection changes, Escape, Apply and mobile layout through the gallery entry point. Run the gallery tests and the web typecheck.

### Task 3. Release and verify

- [ ] Integrate the tested branch with the latest remote main by a normal forward push. Use the repository's main CI and Coolify production workflow.
- [ ] Follow the revision through image builds, staging, deployment and application health. Verify the public media match the local outputs and exercise the deployed picker. Record the verified revision and any remaining defects.
