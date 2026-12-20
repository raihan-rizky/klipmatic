# Publishable first drafts for editable motion graphics

20 December 2026 · Approved design · Implementation baseline `66e3613`

## Outcome

A guest enters a brief once, opens the first completed preview, and can download a video worth publishing. The owner selected editable motion graphics and the original 15-second Kopi Pagi promo as the acceptance benchmark. The improvements belong to the general generator. Coffee artwork, Indonesian phrases and brand names belong in the benchmark fixture.

## Approaches

| Approach | What it gives a creator | Decision |
|---|---|---|
| Improve the editable generator | Direct the eye with type, carry the same artwork through cuts and retain precise control over timing. Requires design and testing of the layouts. | Selected. Serves prompt-only guests on the current budget. |
| Build around a product photo | Preserve real packaging and logos. The result depends on a suitable image and its available viewpoints. | A different priority for sellers who bring assets. |
| Generate footage through a video API | Produce lifelike movement. Introduces a separate media bill and gives less control over individual objects. | Outside this release. |

## Benchmark

Submit this text verbatim in a fresh guest session with portrait output, 15 seconds and sound enabled.

> Buat promo tipografi kinetik vertikal 15 detik untuk kedai fiktif Kopi Pagi. Gunakan latar biru tengah malam, teks krem tebal dan aksen jingga hangat. Detik 0-5, matahari jingga terbit perlahan di atas tulisan "Selamat pagi". Detik 5-10, tampilkan cangkir kopi berwarna krem dengan dua garis uap melengkung yang bergerak naik, judul "Kopi Pagi". Detik 10-15, cangkir bergeser lembut ke atas, teks "Seduh harimu" muncul di bawahnya. Satu judul per adegan, rata tengah, dengan ruang lega untuk membaca. Gunakan transisi halus dan bunyi pop lembut.

The archived production MP4 from `597f258` already delivered 450 frames, the requested cuts and audible soft pops. At seven seconds, the brand name spans 281 of 1,080 pixels, about 94 pixels at a 360-pixel viewing width. All three titles share a size and weight. On the newer baseline, the planner still starts portrait captions in a band 7% of the frame height. The target is a stronger hierarchy with the breathing room the brief asks for.

| Time and frames at 30 fps | What the guest should see |
|---|---|
| 0–5 s · 0–149 | An orange sun rises slowly above the centered, bold cream greeting **Selamat pagi**. A short entrance lets the viewer read the greeting while the sun continues upward. |
| 5–10 s · 150–299 | **Kopi Pagi** is the most prominent title. A recognizable cream cup has an attached handle and two distinct curved steam strokes rising from the coffee. |
| 10–15 s · 300–449 | The same cup lifts gently from its previous pose. **Seduh harimu** appears below it and stays readable through the close. |

Use the midnight-blue background throughout, one visible title per scene and smooth transitions centered on frames 150 and 300. The transition envelope may span the cut. Each title and its scene still own exactly their specified frame range.

## Generation and editing

**Title composition.** In the existing planning request, distinguish a brand headline, a supporting line and an explanatory label. Bind explicitly quoted copy from the original brief to its shot and preserve it through fitting. Reserve space around the moving subject and size the text using the available width and the bundled font. Use one purposeful native text entrance for each kinetic title and hold the settled words long enough to read. A request for still text, a fixed position or a different hierarchy takes precedence. When a role is unspecified, use the existing caption treatment.

For this benchmark the art direction is a settled brand title spanning **55–70% of the portrait width**, roughly 198–252 pixels at 360 pixels wide. Give the greeting and closing line less visual weight. Center the visible lettering, keep it clear of the cup and steam, and allow a maximum of 0.8 seconds for the entrance. Leave at least three seconds per shot with its full title readable. These are acceptance targets for this short brand name. A long title can wrap or fit to its box while preserving quoted words.

**Recurring artwork.** Let the planner define the first appearance of a subject as named editable parts and refer back to that definition in later shots. Within one generation, resolve the reference before checking each scene for real artwork and visible action. Reuse the cup body, rim, handle, fills and their relative geometry. Steam is a separate animated detail. Carry the cup's pose across the cut and apply the requested lift to the whole assembly. Distinguish separate instances when a brief calls for two similar objects. An explicit change of appearance can introduce a variant. Unfamiliar subjects still use the general drawing path.

Resolve only backward references to named instances from the same run. Validate the expanded parts against the scene and track budgets, then save ordinary scene-local layers with stable IDs. **Each shot is independently editable.** A creator can recolor the closing cup or change its title, undo, reopen, and export. Other shots retain their generated artwork. Store the expanded plan with the run so resuming an interrupted stream reuses the same parts and timing. Older plans and saved videos use their recorded layout.

**Fit the existing stream.** The worker checkpoints the storyboard before the caption records arrive. Reserve the title region and subject bounds at that checkpoint. When the wording arrives, persist its copy, box, type size and fit limits within the existing layer checkpoint and user-edit conflict handling. Preview and browser export measure the glyphs with the shared renderer and bundled font. Size the composition in output pixels so a narrower editor window preserves the layout.

**Sound and cost.** Include named cues such as soft pop in a small locally selected list inside the same generation prompt. Retain a broad fallback for ambiguous sound briefs and honor the sound toggle. Align restrained pops with the visible accents. Use the current encoder, VPS and provider subscription. Run numeric bounds and motion checks over the planned tracks on the worker. Layout selection, continuity checks and text fitting need no additional paid inference on the normal path.

The monthly baseline is **Rp165,000**, comprising Rp25,000 VPS, Rp100,000 AI and Rp40,000 proxy. At 100 completed 15-second videos this averages Rp1,650 per video across those bills. The configured 200-video cap is an admission setting. Provider funding beyond 100 is unconfirmed. Count provider calls, retries, input size and time to first preview against the current path. Existing account allowances, operator controls and refunds govern all benchmark runs.

## Acceptance and release evidence

1. **Replay locally.** Use the saved storyboard and regression fixtures to check layout, long quoted text, recurring and distinct subjects, explicit still text and the old-plan read path. Validate frame ranges, subject bounds at motion keys, intentional contact, and title clearance. Reuse the existing layout and render tests across supported aspect ratios. Keep full video decoding and perceptual inspection in release verification.
2. **Record the untouched first attempt.** For the live acceptance run, use a new guest with three videos left and submit the exact prompt once. Save the first-result timeline and downloaded MP4. Record provider attempts and completion time. Success requires a first draft that can be published without editing or pressing Retry. Download, reload and confirm two videos left for the same guest with zero pending.
3. **Inspect the export.** Decode all 450 frames at 1080 × 1920 and 30 fps. Inspect both sides of each cut and measure the settled brand lettering at seven seconds. Verify upward motion of the sun, two curved steam traces and the closing cup against the background. Compare cup parts in object coordinates and inspect their pose at the join. Match the decoded audio to the bundled soft-pop sample and listen at normal playback. A missing title, changed cup silhouette, early cut or missing requested sound fails the benchmark.
4. **Judge publishability and editability separately.** Review the untouched export beside the archived clip at phone size with sound. The editorial question is “Would you post this first draft as it is?” Record that judgment alongside the technical checks. Then use a copy to change a title, move a cup part and adjust a cue. Save, reopen and export the copy to prove the pieces remain editable while preserving the first-draft evidence.

### Checks beyond the coffee benchmark

Replay three independent Indonesian briefs through the same planner and renderer using recorded or hand-authored provider records. A running-shoe promotion should emphasize its supplied discount and preserve the particular shoe across shots. A solar-eclipse explainer requesting zero text should use the three celestial bodies and show the Moon crossing between Earth and the Sun. A concert invitation should assign the supplied title, location and date to its requested 0–3, 3–8 and 8–15 second intervals. With no schedule in a brief, use the selected duration and the existing pacing rules.

These checks exercise the supported behaviors without provider traffic. Keep Kopi Pagi as the single live guest acceptance run. Judge other genres on untouched first drafts as they become available during normal use. The title-width target and three equal shots belong to the coffee benchmark.

## Decisions for implementation

The builder can choose the internal names for text roles and subject references, the bounded layout candidates, and the easing curves within the timing and readability targets. Keep the current six-scene and 48-visual-track limits. Prefer local fit or placement corrections when they preserve the brief. If a plan cannot satisfy its required artwork or timing, use the existing failure and recovery path. A new paid critic, a shared asset service and global linked editing are outside the selected scope.
