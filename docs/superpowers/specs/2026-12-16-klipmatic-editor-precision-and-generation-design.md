# Klipmatic editor precision and generation progress

December 16, 2026 · Draft for approval

## Intent

Make the HyperFrames editor easier to work in while AI is generating layers. A user should see whether they are waiting for a worker, an AI response, or specific layers. As soon as a layer is ready, they can move it in time, trim it precisely, or position it in the preview. The user asked for Kdenlive's timeline controls, OpenCut's direct manipulation, and a distinctive progress display that stays clear.

The recent production sample is small. One completed layer edit took 35 seconds end to end. Queue waits were short for the three completed runs sampled. Current records capture queue wait but lack durable per-phase times for a reliable estimate. The editor already publishes ready layers, supports undo and visibility, and saves edits to a revision. Its timeline fits the whole duration and supports edge trimming. The preview currently draws the composition without an object selection overlay.

## Approaches

1. **Improve the existing generation flow. Selected.** Show observed progress on the timeline, measure where time goes, and compact single-layer AI requests. Add frame-based timeline and canvas controls to the current editor. This gives every project clearer feedback and keeps setup simple. Numeric ETA coverage increases as timing samples accumulate.
2. **Add an instant editable starter.** Open a preset composition immediately while AI fills the requested layers. This reduces time to the first edit and introduces template content into the initial preview. It suits a preset-led workflow. The user selected option 1.

## Progress in the editor

Put the generation strip directly below the project header so the stage and elapsed time are visible above the canvas, including on narrow screens. After the plan arrives, show a row of angled marks in planned layer order. Each mark represents one layer in this run and selects its timeline row when clicked. An outlined mark is pending, a solid mark is ready, a crossed mark needs attention, and a dash marks a skipped slot. The label gives the exact count. A newly ready layer briefly changes from an outline to a solid tile on its existing timeline row. The layer name, position, and trim handles stay in place. Use the editor's accent color sparingly and give every status a text or shape cue. Reduced-motion mode shows the same states immediately.

Example with illustrative timings:

```text
Generating layers         3 of 6 ready · 36 s elapsed · About 20–45 s left
                          ▰ ▰ ▰ ▱ ▱ ▱
…
Timeline                 [Snap on] [−] [Fit] [+]  [Add layer]
Backdrop          Ready    ███████████████████████████████
Headline          Ready       ███████████████████████
Lower third       Queued                ┌────────────────┐
Text rise         Waiting for Lower third ┌──────┐
```

- For a full composition, show **Queued**, **Preparing media** when media preparation is underway, **Waiting for AI** after dispatch, and **Generating layers** as usable stream content arrives. The count uses the run's accepted plan and the layers published by that run. A manual edit, a hidden layer, or a preset layer that was already ready leaves the count stable. A generated effect waiting on its target names that dependency on its row. Keep elapsed time and status visible while the totals are unknown. If the user takes over a pending layer or removes its group, count that slot as **Skipped** and give the reason in its progress detail. Selecting the mark for a removed row reveals the detail in the strip. End with a count of ready, skipped, and failed slots as applicable.
- For a prompt that adds or changes one layer, show status on its row and in the selected layer's inspector. Keep a ready layer editable while a prompt for it is running. Associate each status with the initiating run. Prompts for different layers can progress concurrently. If the same layer receives two prompts across tabs, the newest run owns the row and the older result is recorded as superseded. A result from the current run that conflicts with a newer manual edit is available for review through the existing suggestion actions. Show each completion or failure in place, with **Retry** where the existing job permits it. A failed late layer leaves completed layers available.
- Show **Taking longer than usual** if a run passes its estimated upper bound without meaningful progress. If the editor loses its connection, keep the last known layer state and show **Reconnecting**. On return, recover the run and elapsed time from the server. A screen reader hears meaningful stage changes and retry or completion announcements. The ticking time is available to read on demand.
- Final export begins with **Render MP4** or **Render ready layers**. The clicked browser snapshot follows the current timeline edits and visible ready layers. The generation status is editor UI. Saved Videos shows the finished file after upload verification.

## Measure and reduce generation time

Persist worker claim, input preparation, AI dispatch, first usable response content, first ready layer, and terminal timestamps for each attempt. Record the plan size and the completed slot count as layers publish. Derive the active run and its timings from server data, scoped by owner and revision. Return run-specific progress with existing layer polling and use Realtime to wake that polling. New timing fields tolerate older runs and out-of-order events. Store timestamps and counts without including prompt text, input images, or layer contents in telemetry.

Use comparable successful runs for an approximate remaining-time range. Start with at least 20 recent samples for the same request mode and milestone. Separate full compositions from add/change-layer prompts, and account for preset use, media preparation, and remaining planned layers where samples support it. Use elapsed time and observed stages when the estimate is unavailable or stale. Round the range to a useful interval and refresh on a new stage or ready layer. Keep historical aggregation off the two-second editor polling path.

For a single-layer edit, send the selected layer, output settings, relevant target or group, and the owned assets required for the edit. For a new layer, include the relevant neighboring layers and valid target choices. Use a compact response contract for fields the AI can change. Keep the existing provider, model, validation, and layer checkpointing.

Prioritize a shorter time to a usable result for add and edit prompts. For full compositions, prioritize a reliable time to the first editable layer and instrument the full run. This pass targets speed gains in single-layer requests. Full-scene optimization depends on which stage the measurements identify. Compare median and 90th-percentile times to first ready layer and to completion with equivalent requests before and after the change. Check for regressions in full-scene generation and compare successful result rates before interpreting a latency improvement.

## Precise timeline and canvas edits

- Drag a ready layer's body to move its entire time range. Trim either edge using the existing handles. Snap to the playhead, project boundaries, and visible ready layer edges across rows. Show the snapped frame while dragging. Zoom around the playhead and use **Fit** to restore the whole composition. Keep the ruler and layer names readable during horizontal scrolling. Give the selected layer accessible timing fields and a keyboard path for single-frame moves and trims.
- Movement uses integer frames, keeps a layer's duration, and stays within the project. Grouped layers use the parent interval for movement bounds. The group row keeps its timing and expansion controls. Freeze snap candidates for the active gesture so a newly generated layer cannot pull a trim away from the pointer. One completed gesture creates one undo entry. Escape, lost pointer capture, or a conflicting remote change to the dragged fields cancels the preview.
- Click a visible drawable layer in the canvas to select it in the timeline and inspector. Select the topmost eligible layer where layers overlap. When that layer belongs to a collapsed style group, select and move the group as a unit. Expand the group to select its individual layers in the canvas. Drag the selection to position it at the paused frame, with guides for the canvas center and visible neighbors. Use the preview's current fit and group transforms when mapping coordinates. The inspector's position fields provide the same operation for keyboard and touch use. Keep handles and guides outside the pixels sent to the browser encoder.

## Acceptance

- Exercise queueing, an AI stall before the first layer, several incremental arrivals, a failed layer, a skipped slot, a reconnect, and overlapping prompts for both different layers and the same layer across tabs. Check exact run counts, accessible statuses, elapsed time continuity, and the transition between an estimate and an elapsed-only state. Confirm an arrival leaves the selected ready layer and any in-progress edit in place.
- Time representative full-scene, new-layer, and edit-layer requests. Verify the compact requests preserve intended text, timing, asset ownership, and effect targeting. Confirm that generation still commits each layer independently and that manual changes survive later arrivals.
- Verify move, trim, fit, snapping, undo, selection, and canvas positioning at different zoom levels and output shapes. Include a grouped layer, a hidden layer, a keyboard session, and a narrow touch layout. Capture a manual partial MP4 and check that it matches the edited composition at the clicked snapshot.

[Kdenlive timeline editing](https://docs.kdenlive.org/en/cutting_and_assembling/editing.html#snap) · [OpenCut releases](https://github.com/OpenCut-app/OpenCut/releases) · [Carbon progress guidance](https://www.carbondesignsystem.com/building-blocks/core/components/progress-bar/guidelines)
