# HyperFrames styling for analyzed clips

December 14, 2026 · Draft for review

## Intent

Klipmatic helps people turn a moment from a longer video into a short they can publish. The requested improvement is how that moment is edited and presented. An analyzed clip gets a suggested HyperFrames style. Its editor lets the user see the look on their own footage, adjust it, then export it with the timeline's audio. The candidate range, analysis score, and existing trims serve as inputs to this workflow.

## Approaches

| Workflow | Experience | Tradeoff |
| --- | --- | --- |
| Suggested style in the editor, chosen by the user | The analysis results suggest a style. The editor previews it on the clip, lets the user adjust the edit, and exports the styled timeline. | Requires one seekable composition to work with the editor's playback, scrubbing, and frame export. Users can correct the look and timing before export. |
| Finished MP4 from the results page | The user chooses a style, waits for a render, and downloads a finished MP4. | Saves a trip to the editor. Every style adjustment requires a fresh render, and the effects are baked into the downloaded video. |

## From a candidate to a styled export

```text
Kandidat klip                         Editor klip
Judul dan hook                        Pratinjau klip
Saran gaya · Cobalt Grid              Gaya klip  [Cobalt Grid · Saran]
[Edit klip]                           [Pratinjau gaya]  [Terapkan]
                                      Timeline          [Ekspor MP4]
```

1. Each candidate shows a **Saran gaya** with its preset name. **Edit klip** opens the existing clip, with its current crop, captions, audio, and saved timeline. The **Gaya klip** panel is available for candidate-based clips on desktop and mobile, including candidates created before this feature.
2. The panel starts from the currently applied style, or offers the suggested preset for preview when the clip has no saved style. The user can audition the suggestion, choose a different preset, or choose **Tanpa gaya**. Preview uses the actual footage and transcript. Start the audition at the first frame so the opening animation is visible, and let the user play or scrub the full edit. Closing the preview without applying restores the previous look and playhead. Export becomes available again when the user applies or closes the audition.
3. **Terapkan** commits one undoable edit. The panel allows changes to hook copy and the time it stays on screen, and separate toggles for caption motion and camera punch-ins. Start with a three-second hook taken from the candidate, clipped to the available timeline duration. Use the title if the candidate has no hook. Clear the copy to hide the overlay. The existing caption controls continue to own caption visibility, position, typography, and colors. Applying a style changes how captions move and how the hook and accents are presented. **Tanpa gaya** removes the style in one action. Applied settings are saved with the edit and load on return.
4. Export through **Ekspor MP4**. The preview and encoded frames use the same composition at the same timeline time. Keep source speech, added audio, trims, and mute settings in the existing mix.

## Starting presets and recommendations

The first three presets reuse Klipmatic's existing style names, palettes, and locally packaged fonts. Each gives the short a distinct treatment for the opening hook, graphics, and movement.

| Preset | Editing treatment | Suggested use |
| --- | --- | --- |
| Blockframe | High-contrast hook, quick emphasis, and the strongest punch-in of the three. | A reveal, sharp opinion, or energetic opening. |
| Cobalt Grid | A structured title, timed markers, and short, restrained motion. | How-tos, steps, and lists. |
| Editorial Forest | A softer hook entrance, subtle rules, and slower motion. | Conversation, storytelling, and the general fallback. |

Use one deterministic recommendation in the results list and editor. Match common Indonesian and English instructional cues in the candidate title and hook for Cobalt Grid first. Match explicit reveal or emphasis cues for Blockframe next. Use Editorial Forest otherwise. Show the recommendation as an editable suggestion. The approach can read stored candidates directly and uses the existing analysis request and cache. All three styles can be chosen for any candidate.

## Composition and persistence

- Build three app-authored HyperFrames compositions against Klipmatic's pinned runtime. Drive them by the editor's output time with an explicit seek. Each composition exposes its visual state as a small set of values the existing compositor can draw, including hook and accent opacity and position, caption scale, and primary video zoom. Both preview and export sample that same composition through the same adapter. Wait for runtime and font readiness before drawing styled frames, and give an export its own adapter instance so playback and export can operate independently. Use the packaged runtime and fonts in both paths. [HyperFrames seek protocol](https://hyperframes.heygen.com/packages/engine)
- Keep captions and punch-in cues aligned with the current edit by using the mapped transcript timestamps after trims, splits, and moves. Show the hook once from timeline zero. Apply bounded punch-ins around the candidate footage's current crop focus, within visible ranges on the primary track. Skip speech-driven motion during gaps or when a usable transcript is unavailable. Position and animate captions through a single caption layer. Scale the style layout to the timeline's output dimensions and support the full editable duration, including clips longer than thirty seconds.
- Store an optional, versioned style setting in the clip's existing edit JSON. It records the preset ID and the user's hook and motion controls. The owner-scoped clip endpoints use the same validation and normalization as the editor. A missing setting means **Tanpa gaya** for older clips. Treat a failed or unavailable runtime as a visible style error. Allow retry or removal, and stop a styled export if the required composition cannot be drawn. Ordinary clip editing and playback remain usable during a style load error.
- Load only registered, application-owned compositions for analyzed clips. Pass candidate text and controls as typed data. The existing isolated render and preview paths handle prompt-generated HyperFrames code and its assets. Clip styling uses the browser editor and MP4 encoder and is available to anyone with edit access to the candidate, including when `HYPERFRAMES_ENABLED` is `false`. That flag governs prompt-to-video generation.

## Acceptance

- Open a project with previously analyzed candidates. Verify that the displayed recommendation matches the editor, each preset can be auditioned, and closing a preview keeps the prior look, timeline and save state. Check keyboard, touch, and narrow-screen access to the panel.
- Apply a preset, edit the hook and duration, toggle each motion control, and change a caption setting. Verify undo and redo, autosave and reload, and that removing the style restores the base treatment while keeping the user's caption and crop settings.
- Use a candidate longer than thirty seconds with spoken audio and timed captions. Trim and split it, then compare sampled preview and decoded export frames at the opening, at a later motion cue beyond thirty seconds, and after a seek backward. Verify the MP4's frame dimensions, duration, and audio alignment. Check an edited clip with missing transcript data and one with captions disabled.
- Check a style-load failure and retry, a clip saved before styling, an already-generated HyperFrames clip, and the owner check on clip reads and saves. Verify the recommendation and styling with prompt-to-video generation disabled. Verify that exported frames contain the applied effect without a duplicate caption layer.

The choice of presets, text-based recommendation, and use of the existing browser export are proposed implementation decisions. Exact cue thresholds, module boundaries, and the runtime adapter's internal API are left to the builder.
