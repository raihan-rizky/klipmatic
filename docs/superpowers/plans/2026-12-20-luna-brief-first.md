# Luna Brief-First 2D Generation

> Execute in the isolated feature worktree with Test-Driven Development and Verification Before Completion.

## Goal

Generate editable 2D scenes from the brief and support all 132 audited style profiles through the same planner.

## Architecture

Use a streamed intent record grounded in the brief, a planned storyboard of bounded scene objects, and separate caption records. Resolve visual rules from versioned local data. Compile subject geometry, effects, and captions into ordinary timeline tracks.

## Work

- [ ] Verify the current web and worker generation suites on the release baseline.
- [x] Test that a new brief excludes saved artwork and rejects a gallery sample about the wrong subject.
- [x] Add the versioned planner protocol, validate inputs before the storyboard checkpoint and preserve scoped edits and retry.
- [x] Add selectable vector art and transform keyframes to ordinary layers. Share rendering across preview, export and the isolated source bundle. Verify edits, hide, undo and reload.
- [x] Register all 132 profiles, support category filtering and search, and verify all 396 profile and aspect combinations with one shared fixture.
- [x] Compare Diagram Animasi and Editorial Cutout with the same live eclipse brief. Test two styles with the same monochrome zipper fixture.
- [x] Generate, edit, reopen and export vertical MP4s locally. Record the source of each preview separately.

## Compatibility checks

- Keep previously saved compositions and in-flight generations readable.
- Use prior composition only on routes that explicitly edit it. Keep manual starter insertion available.
- Validate scene semantics before publishing partial art. Keep linked graphics individually editable.
- Use the same visual sampling at frame zero, state changes, cuts, and the last frame.
- Use static local art and licensed or owned media. Preserve 2D across both aspect ratios.
