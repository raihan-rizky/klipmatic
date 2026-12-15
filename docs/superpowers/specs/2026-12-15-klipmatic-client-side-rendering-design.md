# Client-side MP4 rendering in Klipmatic

December 15, 2026 · Proposed for approval

## Intent and scope

Run every user-initiated final video export on the user's device. In the HyperFrames layer editor, **Render MP4** and **Render ready layers** capture the current edit, compose the frames, and produce an MP4 in the browser. Klipmatic saves the finished file privately in **Saved Videos** and offers a local download. The conventional clip editor already encodes MP4 locally and can upload finished edits. [Current browser exporter](../../../apps/web/lib/browserExport.ts) · [Existing save flow](../../../apps/web/lib/hyperframes/browserSave.ts)

The scope is final video export. AI generation, source ingestion, candidate thumbnails and previews, project autosave, and cloud storage have separate responsibilities. The browser starts an export only on an explicit click. An unsupported device shows a compatibility message. A failed export waits for an explicit retry, and a failed upload can retry with the existing MP4.

## Approaches

1. **Shared canvas renderer, selected.** The layer preview and MP4 export sample the same frame compositor. It renders Klipmatic's existing typed layers and uses the conventional editor's MP4 encoder. This works across browser engines with compatible codecs. Porting the current typography and effects requires visual verification.
2. **Chrome-first HTML capture.** Capture the existing preview with HTML-in-Canvas and feed it into the browser encoder. This can reuse more of the current HTML and CSS directly. It restricts the rollout to compatible browser builds and would need a separate path for broader coverage. [Chrome's HTML-in-Canvas guide](https://developer.chrome.com/docs/modern-web-guidance/guides/visual-design/export-html-media-from-canvas)

The first approach follows the user's choice of broader browser support and gives preview and export a single source for frame timing.

## Editor and export behavior

```text
Render MP4 → Preparing media → Rendering 148 of 450 → Saving video → Saved Videos
                                    Cancel                      Retry save / Download MP4
```

- At the click, freeze the current tab's edit, including changes that autosave has yet to acknowledge. Capture ready layers, hidden states, layer order, trims, group transforms, effect targets, and output settings. **Render ready layers** uses the same snapshot rules while pending layers continue to arrive. Later arrivals and edits belong to the next export. A placeholder or an effect without a drawable target contributes no pixels.
- Keep the timeline usable during rendering. Allow one active export per editor tab, report actual frame progress, and make **Cancel** stop local work. A canceled encode creates no saved video. Once an upload begins, reconcile its status before reporting cancellation so a completed save remains discoverable. Leaving the page interrupts an unfinished local render. Returning to the project requires a new user action to render.
- Show the completed MP4 as downloadable as soon as the browser has encoded it. Save that exact file to **Saved Videos**, with playback, download, and **Open as clip** after publication. If saving fails, keep the encoded file in the session for **Retry save** and **Download MP4**. Render retries use the captured snapshot. Starting a fresh export captures the latest edit.

## Frame renderer and browser support

Use the existing validated composition document and project output settings. A shared canvas compositor maps a frame number to ordered drawing operations. Preserve text wrapping and bundled font weights, image fit, shape geometry, opacity, masks, group timing, and all shipped effects. Use the same compositor for scrubbing, playback, and encoded frames. Keep the Lemo OpusCar, HyperFrames, and Animate.css presets editable in both separate-layer and grouped views. [Layer contract](../../../packages/hyperframes/src/layers.ts) · [Approved editor design](2026-12-14-hyperframes-manual-render-and-saved-videos-design.md)

Feed the canvas into the existing Mediabunny MP4 path with explicit frame timestamps. Support 1080×1920, 1920×1080, and 1080×1080 at 30 fps for 10, 15, or 30 seconds. The current typed layer format produces silent video. The conventional clip editor uses AAC for its existing audio mix. Check the exact H.264 configuration on the device before encoding, including dimensions and frame rate. Use a worker and `OffscreenCanvas` when they can reproduce the required effects, and schedule short batches on compatible devices that need the main thread. Await encoder backpressure, reuse drawing surfaces, and bound the decoded-image cache and MP4 output. The layer export limit remains 105 MiB of encoded bytes, equivalent to the existing base64 transport limit. Release resources on completion, cancellation, or failure. [Mediabunny CanvasSource](https://mediabunny.dev/api/CanvasSource) · [Codec configuration checks](https://mediabunny.dev/api/canEncodeVideo)

Target current desktop Chrome and Edge, Safari on macOS and iOS, and Chrome on Android. Exercise Firefox desktop and record the actual configurations supported by each tested browser and device. Verify an end-to-end export on desktop Chromium, a non-Chromium browser, and a real mobile device. Run the same 30-second, 48-layer reference project on each release target, including an image at the existing input limit and representative animated effects. A failure on a verified target with that fixture blocks the release. Codec support and the device's available memory both affect harder workloads. Show a compatibility or capacity message on devices that cannot complete an export, with the edit available for an explicit retry. The exported dimensions, frame rate, and file format follow the project settings.

## Private assets and saving

Use the existing owner-checked revision asset routes and bundled fonts. Authorize the frozen composition and its asset references against the signed-in owner, project, and revision. Persist the canonical snapshot and its hash with the export intent before encoding so an edit captured ahead of autosave can be retried from the project. A repeated request for the same snapshot reuses its active or published export, as today. One tab holds a renewable, expiring attempt while it encodes or uploads. A second tab shows that the export is active. A completed file can be opened from either tab. After cancellation or expiration, the owner can explicitly retry the same frozen snapshot from any signed-in device with access to the project. A stale attempt loses permission to publish.

Adapt the conventional editor's signed upload and publication flow for layer exports. Upload the already-encoded file to a private staging key scoped to the attempt. Finalization checks ownership, the current attempt, bytes, checksum, MP4 format, and track metadata against the authorized output, then publishes one immutable file and one media-asset row. Check the H.264 track, intended dimensions and frame cadence, and duration within one frame of the snapshot. Keep these checks on the uploaded bytes and metadata. Release or expire abandoned attempts, and use the existing artifact lifecycle to collect temporary objects. Verify that a renewed upload URL or a repeated finalization returns the same result for an accepted attempt.

## Older HTML projects and rollout

Preserve access to original projects, available previews, and saved videos through their current links. For a fresh export from an older HTML project, the proposed action is **Create editable copy**. Start a new layered revision from its saved prompt, style, output settings, and owned input snapshots. The owner reviews the new composition and explicitly renders it on their device. Its appearance can differ from the original HTML. A saved legacy MP4 can also open in the conventional clip editor for a fresh edit and local export. The original source and saved files are separate from either new export.

Complete the browser path and verify it in isolated staging before enabling the production switch. Let already-running authorized server exports settle during the cutover, and preserve their published files. Convert outstanding layered requests that have no finished file into retryable snapshots for an explicit browser render. For outstanding legacy requests, expose the editable-copy action with the original source available. Update the export and retry endpoints together so older tabs cannot start a server render after the switch.

Before retiring `hyperframes-renderer`, finish active legacy source validation for older projects where feasible. Serve already-sealed sources through the existing isolated preview. Offer **Create editable copy** for unfinished legacy sources that still require Chromium validation. Keep authenticated previews and artifact cleanup available independently of the renderer. The coordinator currently owns those responsibilities alongside export processing. Update Compose, the build matrix, and the installed deployment trigger's service list together when removing the renderer. [Legacy coordinator](../../../apps/hyperframes-worker/src/coordinator.ts) · [Preview and cleanup service](../../../apps/hyperframes-worker/src/main.ts)

After the switch, any authorized rollback targets a verified browser-export build that can read the same snapshots and stored files. If such a build is unavailable during the first cutover, temporarily pause the affected export action and keep project access and downloads available. Preserve saved files and frozen snapshots across the rollback so owners can retry explicitly once browser export is available. The post-cutover requirement is browser-only rendering, including during recovery.

## Verification and release gates

- Compare preview and decoded export frames at trim boundaries, during animations, and after seeking. Cover all three output shapes, a 30-second export at the supported layer limit, bundled fonts, ready and pending layers, grouped styles, hidden layers, and ordinary clip export with audio. Compare geometry, timing, and appearance with existing fixtures. Allow small codec and font antialiasing differences between devices.
- Verify the capture point by editing before autosave, releasing a pending layer during export, and continuing to edit during encoding. Check cancellation, memory cleanup, the device compatibility message, explicit retries, and interrupted uploads. Confirm retries save a single file and that another account cannot access export attempts or videos.
- Run a browser export smoke check on the GitHub staging runner against the exact release. Click the real export action on a deterministic fixture and check the MP4, the saved playback, and the absence of a server render job. Replace the production deployment gate's current `hyperframes_export` smoke requirement with evidence from that browser check. Keep production health, worker probe, and saved-file checks using a pre-encoded private fixture for storage verification. Qualify the supported staging receipt versions and install a compatible trigger before switching the workflow to browser evidence. Require the exact commit and image digests in either version during the transition. Retire the earlier server smoke once browser evidence gates production. [Current deployment gate](../../../deploy/trigger.py) · [Coolify workflow](../../../.github/workflows/coolify.yml)
- Run staging with the server renderer unavailable before decommissioning it. Check that browser export, Saved Videos, and older project access operate in that configuration. Validate rollback from a staged release, including the ability to repull required images.

Exact module names, API paths, and bounded buffer or disk-backed storage choices are left to the implementation plan.
