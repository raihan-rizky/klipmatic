# Klipmatic editor prompts and estimates

December 18, 2026 · Approved

## Intent

When someone opens **Buka editor** with a new project or a saved prompt draft with no versions, they should see one clear way to turn their prompt into a preview. They can choose a starter if they have a look in mind. Every prompt generation in the editor asks Luna how long it expects the current work to take, including project prompts, new layers, and changes to existing layers.

## Approaches

### Style choice

1. **Visible style picker. Selected by the user.** Put the active style beside the prompt, above a single **Generate preview** button. The optional choice is visible while the default is ready to use.
2. **Style under settings.** Put starters in the same disclosure as duration, format, and images. This takes up less room and adds a step to find the style picker.

### Estimate timing

1. **Ask Luna in the generation stream. Selected by the user.** Show each estimate after the user submits the prompt, as soon as Luna sends it. One model request produces the estimate and the result for that prompt. The first estimate arrives after Luna starts replying.
2. **Ask Luna before submission.** A separate request could show an estimate before the user generates. It would add another inference call and would need a refresh if they changed the prompt or settings.

## Empty editor

```text
Project prompt
[Describe your video                                  ]
[Style · Auto]  [Settings · 9:16 · 15s]
[Generate preview]

Timeline                          [Add layer] [Layer styles]
```

Use the existing editor palette and English control labels. Keep the prompt, style, and submit button together as the layout narrows, and keep the empty preview and timeline visible in the workspace.

- **Style · Auto** opens the existing starter gallery. The gallery lets the user apply a named starter, choose **Editable starters** for layouts Luna selects from the module catalogue, or choose **Auto**. Applying a style returns focus to the style button. The button displays the selected name, such as **Style · BlockFrame**. A saved draft brings back its saved style. Selecting a style preserves the prompt and images and updates the draft.
- **Settings** shows the current format and duration and opens the existing output and image controls. Preserve the defaults of 9:16 and 15 seconds. The same **Generate preview** button submits the prompt, active style, output settings, and images through the existing generation request. A nonblank prompt is required. Keep **Save draft** available through the existing draft action.
- **Add layer** gives users a manual start. The timeline style browser keeps **Add to timeline** for inserting editable preset layers. Its generation-style choice reads **Use as project style** and updates the same style readout in the prompt. Auto clears a selected starter or layer preset from the draft. A saved layer preset stays selected when the user opens and dismisses the starter gallery.

## Luna’s estimate

All prompt actions use the same timing contract. It covers **Generate preview**, **Generate new version**, **Generate layer** from an empty or populated timeline, **Generate layer edit**, **Generate starter edit**, and **Create editable copy** from a saved prompt. Retry and resume ask for an estimate for each fresh attempt. The range describes the remaining work to deliver that run’s editable layers or layer suggestion. **Render MP4** is a later action.

After submission, use the actual job state and elapsed time from when the server accepts the run. Show image upload status while files are being sent. When Luna reports a range, label it as Luna’s estimate. For a project prompt, put the status below the editor header for the selected revision. For a new layer or layer edit, put a compact estimate on the matching timeline row and the full status in its Properties panel. Keep existing manual controls available during a layer prompt. For a collapsed group, show how many layers are generating and show each layer’s estimate when expanded.

```text
Project preview   Generating preview · Luna estimates 20–45 s left
Headline          Generating changes · Luna estimates 5–10 s left
Logo              In queue · 4 s elapsed
```

The times are illustrative. Luna estimates the remaining generation work from its prompt and planned layers. The displayed range counts down from the moment the worker receives it. This is the estimate source for the editor prompts covered by the [editor precision and generation design](2026-12-16-klipmatic-editor-precision-and-generation-design.md).

- Tell Luna to begin every project, new-layer, and layer-edit stream with one JSON record carrying `type: "estimate"` and positive whole numbers `lowerSeconds` and `upperSeconds`. This record comes before the plan for an unstructured scene and before the first layer when the request supplies the slots. Accept the first valid range for each attempt. The lower bound must be at most the upper bound, and the upper bound must fit within the worker’s remaining execution budget at receipt. Continue publishing layers if the record is missing, repeated, or carries invalid bounds.
- Store the validated range, server receipt time, and attempt with its generation job using the existing worker lease. Return per-run progress through the owner-checked project and layer reads in a bounded lookup. Match project progress to the active scene run and layer progress to the run linked to the current pending slot. A new prompt for the same layer takes over that row even when an older response arrives later. Different layers and the scene can show their own statuses concurrently. Use the existing polling and Realtime wakeup. Accept fresh timing data even when the composition has the same sequence. Older responses and responses from other revisions leave the current selection and progress in place.
- Show elapsed time while waiting for Luna or if a valid estimate is unavailable. Round the remaining range to a useful interval and show **Still generating** with elapsed time after it expires. While disconnected, show **Reconnecting** with the last known stage. Refreshing resumes the same accepted attempt and its estimate when available. Completion, failure, and timeout end the estimate and show the existing result or recovery action. Announce meaningful stage changes and the first estimate once per run, and keep the ticking clock quiet.

## Verification

- Open a fresh editor and a saved draft on desktop and a narrow phone viewport. Confirm Auto is the initial style, the named starter can be applied and cleared with the keyboard, and format, duration, and images stay available. Confirm a style change by itself saves only draft state when applicable. Submit once in Auto and once with a starter and verify that both use the same action and send the selected settings. Check that manual and preset layer insertion still open an editable timeline.
- Exercise the Auto, starter, and fixed-preset project paths, a new version, an editable copy, a first layer on the blank timeline, a new layer on a populated timeline, a layer edit, and retry. Assert that each dispatch uses one Luna request and its estimate follows that request. Use streamed fixtures that provide a valid, missing, duplicate, or invalid range and confirm that valid layers remain usable. Check queuing, expiry, completion, failure, timeout, refresh, and reconnect.
- Run two layer prompts on different layers while a scene is generating, and start a newer prompt for the same layer in another tab. Check that the estimates stay on the right rows and the selected layer stays editable. Verify that an older attempt, an out-of-order poll, or another owner cannot supply the displayed estimate. Exercise the stage and estimate on a narrow screen and with the keyboard. Check a representative live Luna response with an isolated test project when the configured provider is available.
