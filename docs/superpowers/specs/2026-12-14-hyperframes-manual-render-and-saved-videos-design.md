# Manual rendering and saved videos in the Klipmatic editor

December 14, 2026 · Draft for review

## Intent

Klipmatic users can try a video idea and choose a style before spending time on an MP4 render. The project owner decides when to render. Finished videos, including finished timeline edits, are available to play and download after reopening the editor on another device.

## Approaches

| Approach | What the editor does | Tradeoff |
| --- | --- | --- |
| Save in the project and offer a download | Keep each finished timeline MP4 in the owner's project alongside the original Hyperframes MP4. The user selected this approach. | Requires private storage and a way to find previous exports. It makes the exact finished file available without encoding it again. |
| Download the timeline edit to the device | Keep the original MP4 and the editable timeline in the project. Download the finished edit as a browser file. | Uses less project storage. Reopening the finished edit requires access to the downloaded file. |

Both approaches use an explicit render action. The selected approach reuses the existing Hyperframes renderer for the original and the browser's timeline encoder for the edited version.

## From prompt to preview to timeline

```text
Editor                                           [Video tersimpan]
Ide video     [Gaya & gambar]                    Pratinjau v1
[Buat pratinjau]                                 Siap dirender   [Render MP4]
Timeline     0:00

Timeline editor                                  [Render & simpan edit]
Video tersimpan → v1 / Edit ...                  [Putar] [Unduh MP4]
```

1. The user enters a prompt, picks a style, and clicks **Buat pratinjau**. Klipmatic saves the revision with its prompt, style, format, duration, and image snapshots. The editor shows generation, validation, and **Siap dirender** as they happen. Reloading restores the same project and revision. Keep the existing timeline-first layout and Indonesian controls on desktop and mobile.
2. The isolated Hyperframes preflight validates the scene and captures a still preview. The existing source player can play and scrub the validated animation when the separate preview origin is configured. The still is available in either configuration. Generating a preview, changing the prompt or style, playing a preview, reopening the editor, and polling status all leave MP4 encoding idle.
3. **Render MP4** starts one render of the indicated saved revision. Show **Dalam antrean**, **Merender MP4**, and **MP4 siap**. A failed render offers **Coba render lagi** from the same saved source. A new attempt takes another click. The action names its version, for example **Render MP4 v1**, and remains available while the user works on a different draft. Viewing or rendering a saved revision preserves the prompt and any newly selected images. Loading that revision's settings into the prompt takes its own explicit action.
4. When the first original MP4 is ready, preserve the direct editor's existing handoff to the timeline. Later revisions are available through history and enter an existing timeline via **Tambahkan v…**. The dedicated Hyperframes project page exposes the same preview and render actions. Opened timelines keep their trims, overlays, audio, and undo state during polling or another revision's generation.

The original Hyperframes MP4 supplies playable media to the current timeline. The user can then trim the video, add media, and click **Render & simpan edit** to encode the finished edit.

## Render requests and existing projects

- Give source validation and MP4 renders distinct queue stages. The generation worker submits validation only. The coordinator seals the source and poster, releases the project's busy state, and returns. An owner-authenticated action is the sole producer of new MP4 render jobs. The render worker checks the authorization recorded for the job and the sealed revision identity before encoding.
- Reuse the project lock and request receipts to handle repeated clicks, two tabs, and dropped responses. A request can claim a ready, idle revision or retry a failed render of the same source. A completed revision returns its existing result. Resuming or polling a request reads the existing job. A failed or expired render lease requires a fresh user action before another encode. Existing source-validation and repair rules continue to apply before a revision is ready.
- Keep the original artifact and generated-media ownership model. For an upgrade, finish or quiesce legacy workers before enabling the new queue contract. Preserve completed artifacts and explicitly requested legacy retries. Unfinished automatic jobs may validate outstanding source. Already validated source returns to **Siap dirender**. The upgrade acceptance test covers both states and an already-rendered project.

## Saving and finding finished videos

- In a Hyperframes timeline, **Render & simpan edit** captures the current edit and starts the existing browser encoder from that click. Associate the export with the edit snapshot from the clicked tab and leave live timeline saves to editor autosave. If two tabs export different edits, each completed export represents its own captured snapshot. Show encoding and upload progress. A successful save produces a dated export entry with clip or version context and **Putar** and **Unduh MP4** actions. The existing candidate-clip export continues to download its result through the current route.
- Use the existing browser-to-object-storage upload pattern with an owner-authorized, short-lived upload to a staging key. Accept completed timeline MP4s within the storage transport's supported file sizes. Verify the uploaded MP4's byte length, container, and integrity against the export request before publishing those exact bytes to a private, immutable object. Only the server can write the published key. Store the project and clip linkage, the snapshot identity, verified file metadata, and completion time. Keep the export and its media available for the life of the project and use the existing Hyperframes artifact cleanup for abandoned uploads and deleted projects.
- Reserve and finalize an export idempotently. A lost response must resolve to the same completed file. After an upload or save failure, offer **Coba simpan lagi** and **Unduh MP4** using the encoded file while it is still available in that browser tab. Refreshing the page restores saved entries and never restarts encoding. A failed save leaves earlier exports playable.
- Add **Video tersimpan** to the editor so people can find finished videos from a fresh session without a project URL. The entry lists the signed-in owner's completed Hyperframes outputs, with the project name and a link back to its editor. The current Hyperframes project and its timeline show their own saved files. Playback and downloads use owner-checked, range-capable delivery. An original is labeled **MP4 asli** and a finished timeline file **Edit**.

## Styles from the HyperFrames registry

Add these options to the existing searchable gallery. The gallery samples show the chosen treatment. Generation uses the versioned motion recipe and offline fonts. The preview and final render play the same saved composition under the existing bundle resource policy. Store the reviewed adaptations locally, pin their upstream paths and revision, and carry the applicable Apache 2.0 notices. [Pinned HyperFrames license](https://github.com/heygen-com/hyperframes/blob/01415e27c87b93f167ad17b7b84b7a2fca2f04cd/LICENSE)

| Style in Klipmatic | Motion and appearance | Upstream component |
| --- | --- | --- |
| Kinetic Type | Bold display type with letters rising into place in sequence | [Bottom Up Letters](https://github.com/heygen-com/hyperframes/blob/01415e27c87b93f167ad17b7b84b7a2fca2f04cd/registry/components/bottom-up-letters/bottom-up-letters.html) |
| Soft Focus | Soft-toned typography with words that come into focus in sequence | [Blur In](https://github.com/heygen-com/hyperframes/blob/01415e27c87b93f167ad17b7b84b7a2fca2f04cd/registry/components/blur-in/blur-in.html) |
| Analog Film | Warm color and a subtle shifting film-grain layer | [Grain Overlay](https://github.com/heygen-com/hyperframes/blob/01415e27c87b93f167ad17b7b84b7a2fca2f04cd/registry/components/grain-overlay/grain-overlay.html) |

Adapt the motion for Klipmatic's seekable GSAP timeline. For grain, use an offline texture compatible with the bundle's image policy and drive its movement from the composition clock. Preserve Auto, the existing starters, and the frozen guidance on saved revisions. Checking a style sample requires no generated project or MP4.

## Acceptance

- On desktop and mobile, generate a preview with a new style. Reload the same revision and try preview playback, editing, and style selection. Verify the generation and validation jobs complete, the preview survives reload, and no MP4 jobs or objects exist before the owner clicks **Render MP4**.
- Exercise the owner action twice and from two tabs, including a lost-response case. Verify one authorized render, one original artifact, and one timeline handoff. Render a saved revision while keeping an in-progress draft. A failed render or lost worker waits for an explicit retry. The retry reuses the saved source. Verify that other accounts cannot start a render or access the resulting files.
- Render a trimmed timeline from an explicit action and save the edited MP4. Confirm that playback and download return the same saved file after refresh and from a second signed-in session reached through **Video tersimpan**. Verify the MP4 matches the clicked tab's edit even when another tab saves different timeline settings. Exercise a failed save and retry, and confirm an earlier edit remains available. The original and saved timeline edit both play independently.
- Confirm the three registry adaptations load offline and their motion can be previewed. Reopen an existing Hyperframes revision and a candidate-based clip through their existing links. Use isolated local data and fixtures for verification.

The builder can choose module boundaries, route and table names, and the storage-copy implementation. The deliverable is a locally verified change to the Hyperframes editor and its timeline export.
