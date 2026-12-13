# Editable layers and manual rendering in the Klipmatic editor

December 14, 2026 · Revised draft for review

## Intent

Generate a starting point in Klipmatic, adjust its layers by hand, and render a finished MP4 when the edit is ready. Keep the editable project and every completed video available when the owner signs in again. Keep the editor responsive while its preview and timeline load.

## Approaches

| Decision | Approach | Tradeoff |
| --- | --- | --- |
| How to edit | One composition layer with controls for the whole scene | Simpler to bridge to the current editor. Position, timing, and visibility apply to the scene as a unit. |
| How to edit | Separate generated layers, selected by the user | Requires a composition format with named elements. Text, images, backgrounds, and effects can be adjusted independently before rendering. |
| Where to save | Download the edited MP4 to the device | The editable project stays online. Access to the finished file depends on the downloaded copy. |
| Where to save | Save the edited MP4 in Klipmatic and offer a download, selected by the user | Uses private project storage and makes the exact finished video available from another device. |

## Editor workflow

```text
Editor · Kopi Pagi                                  [Video tersimpan] [Render MP4]
[Ide video] [Gaya & gambar] [Buat pratinjau]

Pratinjau                          Properti · Judul
                                   [Teks] [Posisi] [Warna]

Timeline                0:00                                                 0:15
Efek · Kinetic Type     [─────]
Teks · Judul            [──────────]
Gambar · Logo                      [──────]
Latar · Warna           [────────────────────────────────────────────────────]
```

1. Open `/editor` to the existing prompt and timeline layout. Keep the shell and prompt usable while the full timeline and preview player load. Lazy-load the layer inspector and style gallery on demand. Use the existing skeleton component in the areas awaiting actual data or code, with dimensions matching the output frame and timeline. After **Buat pratinjau**, place a loading block within the requested time range and show the current generation status. Replace the block with real layer rows when the revision is ready. Keep any already loaded composition usable while another revision prepares. A load failure shows a retry in the affected area.
2. **Buat pratinjau** generates and saves an editable composition using the prompt, style, duration, format, and optional images. Open its layers beside a live preview as soon as they are ready. Play and scrub from the same timeline. On mobile, selecting a layer opens its properties without taking over the preview. Generation, autosave, changing styles, and reopening the editor leave MP4 encoding idle.
3. Each generated text element, image, background, and effect has its own named timeline row with start and end times. Select a row to edit its properties and see changes in the preview. Support adjusting time, order, visibility, and opacity, plus adding and removing supported layers. Text exposes copy, font, color, size, and position. Images expose source, position, and size. Backgrounds expose color. Effects expose the applicable target, timing, and intensity. For example, the owner can change the headline, move the logo, and turn off the rising-letter effect independently. Hide, delete, and reorder operations update the preview and export consistently. Removing a target disables its effects until the user assigns a target again or undoes the deletion. The inspector and timeline share selection, edits are undoable, and autosave makes the edited layer state available on reload.
4. **Render MP4** captures the saved timeline as it appears when the owner clicks. Show the queued, rendering, ready, and failed states beside the render action. On success, the MP4 appears under **Video tersimpan** with **Putar** and **Unduh MP4**. The layer editor stays open for the next change. A failed render offers **Coba render lagi** for the same captured edit. A different edit has its own render action.

## Editable composition and preview

- Ask the existing generation provider for a versioned composition document. It describes supported layer types with stable IDs, stacking order, frame-aligned start and end times, visual properties, and named effects. Images refer to the project's owned, snapshotted inputs within the existing bundle limits. The owner can upload a new image after generation through the existing uploader. Associate an added or replaced image with a durable snapshot before saving the layer edit, and keep snapshots used by saved edits available. Text, fonts, colors, positions, and motion controls are validated typed data. Use the existing output sizes, 10/15/30-second durations, and bundled fonts. Preserve Auto and the existing style starters by using their palette, typography, and layout guidance in document generation.
- Use one application-owned composition runtime for the browser preview and isolated HyperFrames renderer. Both draw the same normalized document, images, fonts, and effect recipes for a given frame. The browser loads the typed document and images through owner-checked routes. The worker packages the same runtime and frozen document into the existing render bundle. Generated content is passed to the runtime as data. The existing HTML composition sandbox remains the reader for older sources. The layer inspector operates on the document using the editor's existing selection, timeline, and undo patterns where applicable.
- Retain the initial generated version and give each layered revision an independently saved working edit. Use a version check on autosave. On a conflict, keep the current tab's edit available and let the user reload the latest saved version or choose **Simpan sebagai versi baru** to keep this edit as a separate revision. Render becomes available once the intended edit has been saved. Generating a successor from an edited revision uses its current saved composition as the starting point and creates a new revision accessible in history. Render freezes a particular saved edit, with its image and effect identities. Edits made while it runs belong to the next render.
- In the new layered workflow, source readiness comes from schema and asset validation. Loading the preview draws the composition in the browser. The generation and preview paths create zero MP4 jobs. The owner-authenticated render operation is the entry point that can enqueue an MP4. Workers verify its stored authorization and edit snapshot before encoding. Use the existing project locking and request receipts so retries of the HTTP request, multiple tabs, and refreshes resolve to the same result. A failed encode or expired render lease waits for a new user click.

## Styles from the HyperFrames registry

Add these motion styles to the existing searchable gallery and make each effect available in the layer inspector. Samples are local. Store adapted recipes with upstream links and a pinned revision, and carry the applicable Apache 2.0 notices. [Pinned HyperFrames license](https://github.com/heygen-com/hyperframes/blob/01415e27c87b93f167ad17b7b84b7a2fca2f04cd/LICENSE)

| Style in Klipmatic | Editable effect | Upstream component |
| --- | --- | --- |
| Kinetic Type | Letters rise in sequence on a selected text layer. | [Bottom Up Letters](https://github.com/heygen-com/hyperframes/blob/01415e27c87b93f167ad17b7b84b7a2fca2f04cd/registry/components/bottom-up-letters/bottom-up-letters.html) |
| Soft Focus | Words come into focus in sequence on a selected text layer. | [Blur In](https://github.com/heygen-com/hyperframes/blob/01415e27c87b93f167ad17b7b84b7a2fca2f04cd/registry/components/blur-in/blur-in.html) |
| Analog Film | An adjustable film-grain layer moves across the composition. | [Grain Overlay](https://github.com/heygen-com/hyperframes/blob/01415e27c87b93f167ad17b7b84b7a2fca2f04cd/registry/components/grain-overlay/grain-overlay.html) |

Drive each effect from the composition clock at the pinned runtime version. Adapt grain to an offline texture compatible with the existing bundle rules. The effect's timeline row controls when it is active. The text and imagery remain independently editable. Use the same recipes during preview and final rendering.

## Saved videos and existing clips

- Keep each completed layer render as a private, immutable export tied to its project, revision, and captured edit. Publish it to the shelf after the renderer and storage checks confirm the MP4. Store metadata needed for playback, downloads, and identifying the edit. **Video tersimpan** is reachable from a fresh `/editor` session and lists the signed-in owner's videos with links to their projects. The project view shows its own previous renders. Existing owner-checked range delivery supplies playback and downloads. Storage and metadata follow project deletion through the Hyperframes artifact lifecycle.
- Existing projects with HTML source or rendered clips keep working through their current links. To create a layered successor from a legacy revision, use its saved prompt, style, format, and image snapshots as the starting point for generation. The result is a new composition. A completed layered render can open as a conventional clip for trim, transitions, and added audio, or be appended to the timeline of another conventional clip in the same project. The picker identifies the exact saved MP4, even when several renders come from the same layered revision. The layer editor stays available in the project for further changes.
- In the conventional editor for Hyperframes clips, **Render & simpan edit** captures the current timeline and uses the existing browser encoder from that click. Associate the export with the initiating tab's snapshot. Live timeline autosave handles live edit state. Reuse the owner-authorized object-storage upload pattern with an expiring staging key and publish verified bytes under a private immutable key. Save and finalize idempotently and show earlier completed exports on return. On an upload failure, keep the encoded file in the session for **Coba simpan lagi** and **Unduh MP4**. The requested deliverable covers exports within the supported storage transport sizes.
- For an upgrade, quiesce legacy generation and coordinator workers before enabling the new queue contract. Preserve published files and explicitly authorized legacy retries. Outstanding automatic jobs can finish validation only. Previously validated legacy sources return to **Siap dirender** for an explicit render request. Exercise this migration on isolated data.

## Acceptance

- Load `/editor` on desktop and mobile with a delayed player, project, and gallery. Check that skeletons occupy the final layout while prompt controls stay usable, that a generation placeholder is replaced by editable rows, and that an open draft survives a new revision loading or a preview failure.
- Generate a composition with text, an attached image, and a registry effect. Change the text, reposition and replace the image, retime and hide the effect, undo a change, and reload. Check that the preview and layer properties reflect the saved edit. Save a conflicting edit as a new version and confirm both versions are available. Check that every new recipe can be previewed with local assets.
- Observe the queue and project storage through generation, play, scrub, autosave, and reload. Confirm no MP4 jobs or new MP4 objects before the explicit render request. Exercise the render action, a repeated request in two tabs, a failed render, and a manual retry. Compare frames at edited times with the preview and verify the finished MP4's dimensions and duration. Confirm that subsequent edits do not change an earlier file.
- Open **Video tersimpan** in a fresh signed-in session. Play and download the same edited file. Check that a different account cannot see its project, assets, or videos. Open a published render as a conventional clip, append a specific saved render to an older timeline, save an edited export, and exercise failed upload recovery. Reopen an older HTML-based revision and an existing clip through their original links.

The builder can choose module boundaries, storage-copy mechanics, and exact route and table names. The deliverable is a locally verified change to Hyperframes generation, its editable timeline, and its saved MP4 workflow.
