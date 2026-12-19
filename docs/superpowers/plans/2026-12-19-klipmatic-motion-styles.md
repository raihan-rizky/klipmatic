# Klipmatic 2D Motion Styles Implementation Plan

> **For agentic workers** Use superpowers:executing-plans and test-driven development. Steps use checkbox syntax.

## Goal

Give Luna two opt-in 2D styles that explain the same idea with visibly different staging, motion, and pacing.

## Architecture

Save `motionStyleId` on the generation draft and run. Luna keys the objects and reactions. The compiler freezes the scene framing and puts each actor and graphic on an editable timeline track. The Canvas renderer samples each track and resolves linked graphics against their source and target. Prior action-layer documents still use their original renderer.

## Stack

Next.js, Python storyboard compiler, Canvas 2D, the existing HyperFrames browser encoder and legacy bundle, Vitest, pytest, Chrome, FFmpeg.

## Design and constraints

Implement the approved Diagram Animasi and Editorial Cutout option. Keep both styles opt-in, editable, and deterministic on seek. Open on meaningful action, reserve captions for short support, and preserve continuity at each cut. Keep prior documents valid. Work in the isolated `codex/klipmatic-motion-styles` checkout and release through CI and Coolify after verification. Keep First Try Failure outside this change.

## Review focus

- Reject unknown or conflicting styles and verify the selected style reaches the saved run.
- Preserve unstyled action data and never accept a style injected into an unstyled storyboard.
- Keep a synchronized pour and correct endpoints for character motion even when using a different easing curve.
- Use a hard cut at an action change in Editorial Cutout and hold the diagram's relationship on screen between adjacent beats.
- Keep layer and caption edits working through save, undo, reload, preview, and export.

### Task 1. Persist the style choice

- [x] Add failing coverage to the existing editor and layer API tests for an opt-in style selection and its queued request, an invalid style, and an existing input without motion style.
- [x] Run the focused Vitest tests and verify the new assertions fail.
- [x] Add the shared IDs `animation-diagram` and `editorial-cutout`, the Style Gallery buttons, and the draft/run fields. Keep the layer starters and modules available in their existing paths.
- [x] Run the same tests and TypeScript validation.

### Task 2. Direct and compile each style

- [x] Add failing worker tests for tagged action layers, style-specific prompt instructions, early captions, a predictable beat schedule for matched briefs, and retaining style across scoped edits.
- [x] Run the focused storyboard and generation tests and verify the new assertions fail.
- [x] Elaborate the initial visual storyboard according to the selected style. Require concrete visual states in each opted-in scene. Use the same beat schedule by scene count, with an early cut from the hook. Store the trusted style on the existing action records, and reuse their existing keyframe, caption, and cut fields.
- [x] Re-run the same tests. Run the worker suites covering streaming, estimates, and draft retries.

### Task 3. Render the two treatments

- [x] Add failing renderer coverage for style round-trip validation, meaningful geometry differences at the same frame, and deterministic styled rendering through the existing bundle.
- [x] Run the package tests and verify the new assertions fail.
- [x] Draw distance and directed flow with an animated ruler, connected positions, and a visible cup cross-section in `action-scene/diagram.ts`. Draw close-up reactions, falling drops, and ripples at matched positions in `action-scene/cutout.ts`. Share the action sampler, shapes, pose math, and Canvas context with the existing renderer. The selected style owns its framing and keyframe easing. Every key still lands on its authored frame.
- [x] Re-run the package tests and both TypeScript checks.

### Task 4. Validate through the real editor

- [x] Generate both styles through the editor with the same exact Indonesian captions and timing per topic. Use a cat and a kettle brief, both 1080×1920 at 30 fps over 15 seconds.
- [x] Save four distinct renders in the local Library. Review both openings from frames 0–90, including frame-zero action and a caption-free comparison, and all four full clips at mobile width. Compare monochrome versions and check at least two of framing, paths, and cadence.
- [x] Edit a choreography keyframe, preview/apply a cut, use undo, save, and reopen. Compare sampled editor preview and browser export frames. Run the normal TypeScript, web, and worker suites.
- [x] Share the four compact MP4s, review comparison, Library IDs, and verification results.

### Follow-up. Publish separable motion tracks

- [x] Write failing generation and composition tests for actor, water, indicator, and caption tracks with stable IDs.
- [x] Put fixed framing on each scene and compile the editable actors and graphics as sibling timeline tracks. Reuse the 2D pose sampler and action artwork in the preview and export paths.
- [x] Verify that changing an actor or graphic stays local to its track and updates only intended attachments. Verify legacy scene documents still render and that removed targets are safe.
- [x] Generate a cat and kettle project per style through Luna. Edit an object, a graphic's visibility, a caption, and a keyframe independently. Check undo, autosave, reopen, and mobile export against the edited preview.
- [ ] Review the combined Luna diff against main. Follow the standard CI and deployment path for the verified change. Check the live revision and read-only production smoke.
