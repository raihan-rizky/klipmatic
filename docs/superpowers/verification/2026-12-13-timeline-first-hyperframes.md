# Timeline-first Hyperframes verification

December 13, 2026 · Local feature branch `codex/timeline-first-hyperframes`

## Generation

A new account registered through the editor with Supabase GoTrue and returned to `/editor`. A database query at that point counted zero projects, jobs and personal API keys for the account. GoTrue and the application used separate disposable databases on the same PostgreSQL instance. The test copied the signed-in user's ID into the application database's auth shim.

The Python queue worker reached 9Router on `pos-vps` through a loopback SSH forward. With operator credentials unset, the worker used the private client key and model `cx/gpt-6.2-sol`. Revision `b1d51f1f-60a0-4cd5-9fdc-3aa93564e620` completed on its first model dispatch. The real coordinator validated the composition, rendered it and published its MP4 to the disposable MinIO bucket.

The browser reopened the pending revision in two tabs. Both timeline-open requests returned HTTP 200. An initial browser run caught Next.js restoring the draft URL in one tab. After updating the native history calls, both tabs reached `/clips/b75fedd9-9a04-44c0-93b4-e67726101db8`. PostgreSQL recorded a single origin clip.

## Editor

On a 390 × 844 viewport, the **Buat video** button occupied vertical pixels 497–541 and the empty timeline occupied pixels 674–804. A project bookmark with a revision from a different project returned HTTP 404.

The original download and the browser's **Ekspor edit MP4** download both probed as H.264 at 1080 × 1920 and 30 fps. Their durations were 15.000 and 6.000 seconds respectively. Reopening the canonical clip URL restored the 6-second trim.

Chrome also reopened the saved edit on the optimized standalone server. Starting from 1.000 seconds, **Putar preview** advanced the timeline to 5.167 seconds and the video to 5.123 seconds over six samples spaced 700 ms apart. The video had enough data to play through at every sample.

Generating from the clip editor produced a second H.264 video at 1080 × 1080, 30 fps and 10.000 seconds. The timeline still contained only its trimmed first clip when the second render became ready. Clicking **Tambahkan v2** added the square video at 6.000 seconds and preserved the 1080 × 1920 output.

The dedicated project bookmark showed its original composer and revision history. A candidate-clip bookmark backed by a disposable media-segment fixture loaded the existing timeline, trim controls and MP4 export action.

## Runtime

Docker Compose 2.40.3 resolved production and the combined development manifests with a disposable sentinel. Only the Python worker received the sentinel. The renderer had one internal network. The test ran the current renderer bundle, pinned vendor scripts, verified fonts, sandboxed Chromium and ffmpeg in a disposable Linux container using the existing worker image. A cold build of the standalone renderer image remains unverified.

An ephemeral Nginx process used the packaged bridge proxy rules with the disposable network's gateway, subnet and port. A container on that subnet retrieved the 36-model catalogue, including the configured model. The proxy rejected the dashboard path. Native worker testing used the private forward documented in [Hyperframes configuration](../../hyperframes.md).

The ignored private file stayed on the worker side of the smoke setup. Byte scans covered 69 development client scripts and 65 optimized client scripts. Both scans confirmed that the client-key value and its worker environment variable name stayed out of browser code.

## Automated checks

- The optimized Next.js build passed, generated all 11 static pages and listed `/editor` as a dynamic route. Windows denied ordinary symlinks during standalone packaging. A verification-only preload retried those operations with directory junctions and file hard links inside `.next/standalone`. The resulting server passed its health check and the playback check above. Its directory junctions reference the local checkout.
- The full Vitest workspace passed 562 tests across 89 files. The PostgreSQL-backed cases used a dedicated database per test file on the disposable PostgreSQL 16 instance.
- All five workspace TypeScript checks passed. The YouTube adapter passed both Node tests.
- The deployment workflow suite passed seven tests and four subtests. The provider, crypto, checkpoint and LLM regression run passed 61 tests.
- All 492 Python worker cases passed across two runs using a disposable PostgreSQL database and MinIO bucket. The first run passed 490 cases. Two workflow-file checks passed on rerun after adding the omitted nightly workflow to the verification checkout.
- On Windows and in the Linux worker image, the browser-runtime suite passed 36 tests per run with one platform-specific skip per run.
