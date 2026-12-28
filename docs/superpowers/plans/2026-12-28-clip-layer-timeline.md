# Clip Layer Timeline Implementation Plan

**Goal**  Put the shared layer timeline controls in the clip editor and preserve clip editing.

**Architecture**  `TimelineRuler` shares time controls between clip and layer timelines. `TimelineEditor` retains the clip track commands and uses the layer editor's panel and row styles. `ClipTimelineLayerActions` adds media or scene placements through the current draft history.

**Tech stack**  React, CSS modules, the Klipmatic timeline engine, and Vitest.

**Spec**  [Clip layer timeline](../specs/2026-12-28-clip-layer-timeline-design.md)

## Timeline and transport

- [x] Cover seeks and zoom alignment in `apps/web/test/TimelineEditor.test.tsx`. Run the existing split, trim, move, and transition cases alongside a delete and undo regression.
- [x] Extract `TimelineRuler` in `apps/web/components/hyperframes/TimelineRuler.tsx` and use it in `LayerTimeline.tsx` and `apps/web/components/editor/TimelineEditor.tsx`. Use clip seconds with a frame-size step and scene frames with a step of one.
- [x] Share the Fit button with Buka editor and scale the clip timeline to the available width.
- [x] Align the ruler, sticky track labels, clip blocks, and playhead in `layerEditor.module.css`. Keep the existing transport handlers in `TimelineToolbar`.

## Layer insertion

- [x] Verify overlay insertion and undo with the real timeline command reducer. Cover a near-end insertion and keep retained scene-image authorization in `apps/web/test/clipSceneSources.test.ts`.
- [x] Add `createClipLayerCommand` in `apps/web/lib/clipTimelineLayers.ts`. Use `insertScenePlacement` for editable layers and `insertAsset` for ready images and built-in sound effects. Clip-authored scenes have no retained image references.
- [x] Reuse `AddLayerForm` and `LayerStyleBrowser` in `apps/web/components/editor/ClipTimelineLayerActions.tsx`. Wire insertion to the normal history and selection path in `ClipEditor.tsx`.
- [x] Render clip-authored placements with a transparent canvas in preview and export. Run clip editor, layer controls, scene placement, timeline engine, and type checks. Review the final diff with GitNexus.

## Editing workspace

- [x] Move the project prompt and version history into a panel opened from the Media rail. Use a side panel on desktop and a bottom sheet on mobile. Preserve pending status, draft conflict recovery, and focus return.
- [x] Group timeline controls around the timecode and scroll the ruler to keep the playhead visible. Review the actual editor at desktop, tablet, and phone widths.
