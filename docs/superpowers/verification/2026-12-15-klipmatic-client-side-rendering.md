# Client-side export verification

## Local browser checks

- The Windows Chrome 159 and Firefox 162 editors opened a title, an owned image, and a rise effect. Opening the project created zero exports. Clicking **Render MP4** encoded 300 frames in a browser worker, uploaded the file with a signed URL, and published one matching media record in disposable PostgreSQL. Saved Videos played and downloaded the same file. Another local session could not access it. The project had zero server render jobs. The local check used guest identities, an S3-compatible test store, and a fixture image probe.
- Chrome encoded 10-second portrait, landscape, and square projects. FFprobe confirmed H.264, the expected dimensions, and exactly 300 frames at 30 fps. The shared MP4 encoder produced a separate conventional-editor fixture with H.264 and AAC.
- Chrome 159, Edge 159, and Firefox 162 encoded the 30-second portrait reference with 48 layers and a 10 MiB image. FFprobe confirmed 900 H.264 frames at 1080×1920 and 30 fps in each file. The reference used a bundled font, an image trim, both title and grain effects, and grouped opacity. The separate-layer presentation was exercised in the landscape fixture.
- The Swiss Motion Graphics sample was checked at frames 29, 30, 44, 69, and 90 in the previous DOM compositor, canvas preview, and decoded MP4. The accent matched within two pixels, the settled title within three pixels, and the canvas redraw of frame 44 matched byte for byte after seeking back. This sampled the trim and snap animation on one preset.
- A local production build in `paused` mode served a previously saved MP4 and returned `EXPORTS_PAUSED` for an explicit retry. The browser-mode endpoint then reopened the exact frozen composition under a new lease.
- An older HTML project link opened and downloaded its original MP4. **Create editable copy** opened a separate layered revision and kept the original source and video associated with the older revision.

## Automated checks

- Vitest covers shared frames, encoder cancellation, frozen snapshots, lease takeover, owner checks, MP4 publication, retired routes, and the database cutover. The browser worker runtime test reproduced a failure restarting on the main thread before the fix. The MP4 test covers the one-frame presentation delay observed in Firefox, a longer delay, and an invalid cadence.
- Deployment unit tests cover both receipt versions, the exact image sets, the version 2 host gate, and the active web export mode. The focused downloader tests cover the pre-encoded storage probe and checksum. Existing Linux-specific source session tests fail on Windows. Three representative failures also reproduced on the base commit.

## Release gates

- The GitHub staging workflow provisions disposable GoTrue users, MinIO, PostgreSQL, and the revision-tagged application images. Its V2 receipt verifies the image set, browser export, Saved Videos playback and download, a matching saved asset, and zero server render jobs.
- Docker staging, the live smoke, and the production migration await a Linux runner and an authorized rollout. A real mobile device and Safari still need qualification. The full staged rollback rehearsal and a reference run through the isolated renderer container remain release checks.
- The rollout requires the version 2 host minimum before migration `0011`. Drive recovery through a qualified browser build or `paused` mode and retain saved MP4s and frozen snapshots. [Rollout procedure](../../../deploy/README.md#qualify-the-browser-cutover)
