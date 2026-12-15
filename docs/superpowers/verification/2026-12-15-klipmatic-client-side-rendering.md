# Client-side export verification

## Local browser checks

- Chrome 159 on Windows opened the Klipmatic editor with a title, an owned image, and a rise effect. Opening the project created zero exports. Clicking **Render MP4** encoded 300 frames in the browser worker, uploaded the file with a signed URL, and published one matching media record in disposable PostgreSQL. Saved Videos played and downloaded the same file. Another local session could not access it. The project had zero server render jobs. The local check used guest identities, an S3-compatible test store, and a fixture image probe.
- Chrome encoded 10-second portrait, landscape, and square projects. FFprobe confirmed H.264, the expected dimensions, and exactly 300 frames at 30 fps. The shared MP4 encoder produced a separate conventional-editor fixture with H.264 and AAC.
- Chrome and Firefox encoded the 30-second portrait reference with 48 layers and a 10 MiB image. The reference used a bundled font, an image trim, both title and grain effects, and grouped opacity. The separate-layer presentation was also exercised in the landscape fixture.

## Release gates

- The GitHub staging workflow provisions disposable GoTrue users, MinIO, PostgreSQL, and the revision-tagged application images. Its V2 receipt verifies the image set, browser export, Saved Videos playback and download, a matching saved asset, and zero server render jobs.
- Docker staging, the live smoke, and the production migration await a Linux runner and an authorized rollout. A Windows development server and test store supplied local end-to-end evidence. A real mobile device and Safari still need qualification. The staged rollback rehearsal and the legacy renderer reference comparison remain release checks.
- The rollout requires the version 2 host minimum before migration `0011`. Drive recovery through a qualified browser build or `paused` mode and retain saved MP4s and frozen snapshots. [Rollout procedure](../../../deploy/README.md#qualify-the-browser-cutover)
