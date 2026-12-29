# Hyperframes projects

Hyperframes creates editable 2D motion graphics from a prompt and optional images. Choose Auto or a style profile in the Style picker, then select **Generate preview**. Luna plans the subjects and actions from the brief, applies the profile's framing and motion rules, and places objects, graphics, and captions on separate tracks. Editable starters lets Luna add saved layouts to the current timeline. Settings holds the images, duration, and format. Available outputs are 1080×1920, 1920×1080 and 1080×1080 at 30 fps, for 10, 15 or 30 seconds.

The 132 catalog profiles adapt visual rules from the [explainer-video style index](https://github.com/doorlessai/explainer-video/blob/47369c4ae24036b039a5edf14ee260b03a516355/styles/INDEX.md).

The editor opens with an **Empty layer**. Add a background, text, shape, image, or effect manually. The timeline’s style gallery can insert an editable preset or apply its look to the project prompt. A starter can be a single layer or a group. Select a layer for **Layer prompt**, or select a group for **Starter prompt**.

Each full prompt opens a revision with its output settings and inputs. Ready layers appear on the timeline while the rest are generating. The editor shows Luna’s time estimate when its response provides a valid range. While it waits, the editor shows the current stage and elapsed time. **Retry unfinished layers** resumes unfinished slots and preserves ready layers and manual edits.

Select **Render MP4** to encode the current composition on your device. **Render ready layers** captures the visible layers while generation continues. You can keep editing the timeline during an export. The encoder uses the snapshot from the click, including edits awaiting autosave. It uploads the finished MP4 to **Saved Videos** for playback, download and **Open as clip**. **Retry save** can reuse the encoded file after a reload if this browser retained it. **Retry render** starts again from the frozen snapshot. The conventional clip editor can append a saved export and render its own edited MP4 locally.

Layer and generated timeline exports of at least 16 MiB use 8 MiB parts. Reopen the editor in the same browser profile to resume a saved local MP4. The upload asks storage which parts it already has. Temporary multipart uploads expire after 24 hours of inactivity. After expiry, the browser can upload the same local MP4 again.

## Generation mode

The Editor’s **Generation mode** slider ranges from a fast Low draft to Max with
spring motion, brighter glow and looping particle layers you can trim or edit.
Max asks the model to review its storyboard before returning the final draft.
New projects start at Medium with **Refine** checked. **Generate with my API
key** uses the Editor’s existing saved or one-time key dialog.

New jobs use budgets of 5, 15, 30 or 75 minutes. Site-specific timeout settings
take precedence when they set a lower limit. Max can use the longer response
window on the shared router. Keep the worker's 9Router proxy read timeout in
sync using the host configuration in the deployment guide.

## Local configuration

Open **Editor** or bookmark `/editor` to start with the prompt and an empty timeline. The first submission saves a resumable project address. Use **Layer styles** to browse pinned samples from Lemo OpusCar, HyperFrames and Animate.css. Scene presets can appear as separate layers or as an expandable group. Older HTML revisions keep their saved source and MP4s. **Create editable copy** starts a new layered revision from the original prompt, style and input snapshots. [Style source notices](../apps/web/public/hyperframes-style-notices.txt)

### Shared 9Router credential

The Python generation worker uses `cx/gpt-6-luna` on 9Router. Set the router client key and base URL in a private worker env file. Its default path with the development overlay is `output/deployment/hyperframes-9router.env`. Production Compose looks for `/etc/klipmatic/hyperframes-9router.env`. On Coolify, set `HYPERFRAMES_9ROUTER_ENV_FILE` to the file's absolute host path so Docker mounts it in the Python worker.

```dotenv
HYPERFRAMES_9ROUTER_API_KEY=<Klipmatic client key from 9Router>
HYPERFRAMES_9ROUTER_BASE_URL=http://172.25.0.1:20129/v1
```

Restrict this file to the account running the worker or Compose. For the native development worker, run `ssh -NT -o ExitOnForwardFailure=yes -L 127.0.0.1:20132:127.0.0.1:20128 pos-vps` and set the base URL to `http://127.0.0.1:20132/v1`. The Docker worker on the VPS uses the bridge address shown above. [Private bridge configuration](../deploy/README.md)

Apply migrations through `packages/db/migrations/0014_hyperframe_stream_milestones.sql`. The migration services pick up numbered migrations automatically. For a manual browser cutover, drain the generation worker and legacy render coordinator before applying `0011` in a transaction. That migration preserves published MP4s and makes unfinished layer exports available for explicit browser retry. [Browser cutover](../deploy/README.md#qualify-the-browser-cutover)

The production migration runner applies new numbered migrations once and refreshes row-security policies transactionally on each run. Reapplying the policy file is safe; it is required when upgrading an existing installation to include the new Hyperframes tables and generated-media ownership rules.

The Python worker handles `hyperframes_layers`. Generation needs `DATABASE_URL`, R2 credentials and the offline font manifest. Layer generation uses streaming output from the configured 9Router endpoint. The Node coordinator serves sealed legacy previews and cleans up temporary artifacts. The browser uses the same canvas compositor for the layer preview and video frames.

Brief-first scene generation defaults to `medium` reasoning effort. Other generation paths default to `max`. The private worker env file can set `HYPERFRAMES_LAYER_SCENE_EFFORT`, `HYPERFRAMES_LAYER_NEW_EFFORT`, `HYPERFRAMES_LAYER_CHANGE_EFFORT`, `HYPERFRAMES_LAYER_MODULES_EFFORT`, and `HYPERFRAMES_LAYER_GROUP_EFFORT` independently. Qualify a setting on the deployed 9Router adapter before changing the corresponding default. The worker records dispatch, first visible text, plan acceptance, and first layer separately. The synthetic provider benchmark is `python -m scripts.benchmark_layer_generation` from `apps/downloader`.

Set these values on the web process:

```dotenv
HYPERFRAMES_ENABLED=true
HYPERFRAMES_APP_ORIGIN=http://localhost:3000
HYPERFRAMES_EXPORT_MODE=browser
```

`HYPERFRAMES_APP_ORIGIN` must equal the URL origin seen by the browser, including the port. Set it explicitly behind a reverse proxy. Mutation checks do not trust arbitrary forwarded-host headers.

Set `HYPERFRAMES_WORKER_MODE=preview-cleanup` on the Node coordinator with `DATABASE_URL`, `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, and `R2_BUCKET`. Run `bun run build` and `bun run start` from `apps/hyperframes-worker`. For source development, run `bun apps/hyperframes-worker/src/main.ts` from the repository root.

For optional animated source preview, set the same `HYPERFRAMES_APP_ORIGIN`, `HYPERFRAMES_PREVIEW_ORIGIN`, and `HYPERFRAMES_PREVIEW_SECRET` on web and coordinator. The secret must contain at least 32 characters. Use a different hostname with no application cookies, for example app `http://localhost:3000` and preview `http://127.0.0.1:9021`. Use HTTPS outside loopback. Leave preview origin and secret unset for poster/MP4-only preview. Capabilities expire after five minutes and remain scoped to one sealed revision.

Start the local Compose overlay with the following command. Add a preview secret to enable animated source preview.

```sh
docker compose -f docker-compose.dev.yml -f docker-compose.hyperframes.yml up --build
```

This command is for a local development environment. It is not a production deployment configuration. Configure the existing web storage/auth settings and initialize the storage bucket as for other Klipmatic features. The Python worker reads existing provider settings from `.env`.

Final export needs WebCodecs H.264 encoding on HTTPS or loopback. Layer projects export at 30 fps. **Sound effects** starts enabled for new videos. Luna selects effects from the bundled library. When the plan omits valid cues, the editor adds effects timed to the action, reveal or cut. Each sound has its own track. Adjust its timing or volume, add a cue with **Add layer → Sound effect**, or turn off **Sound effects** in generation settings for a silent version. Exports with audible layers need AAC encoding support.

## Pinned resources and persistence

Legacy previews use Hyperframes/player 0.10.35 and GSAP 3.14.2. The font manifest includes license and provenance information. Web `dev` and `build` verify and copy the 38 bundled faces into a public directory.

Saved source, response checkpoints, input snapshots, posters and MP4s use the `hyperframes/` namespace. Exclude this namespace from short-lived upload and segment lifecycle rules. The web API checks upload ownership, checksum and MP4 metadata before publishing. Image preparation holds protect inputs until durable snapshots exist. Temporary artifacts and deleted-project tombstones are retried by the coordinator's cleanup loop after 24 hours.

The SQL migration remains authoritative for immutable-publication triggers, deferred project/revision references and the input foreign key's column-specific `SET NULL`. Drizzle does not express all of those PostgreSQL features. Preserve them when creating future migrations; do not regenerate earlier applied migrations.

## Verification and troubleshooting

`deploy/run-staging-check.sh` opens the release editor in Chrome, clicks **Render MP4**, verifies Saved Videos playback and download, and checks for zero server render jobs. `apps/hyperframes-renderer/test/acceptance.mjs` can exercise the historical renderer in separate reference testing. Use disposable databases and storage for integration checks. [Staging procedure](../deploy/README.md#qualify-the-browser-cutover)

- If the shared provider fails, check the worker's 9Router credential and model access, then retry generation.
- If a legacy preview is unavailable, open its saved MP4 or use **Create editable copy**.
- **Saved on this device** means this browser has stored the pending edit. If an edit overlaps a newer saved value, review the values and apply your choices, or use **Save as new version** to keep a separate revision.
- If browser encoding is unavailable, open the project on a compatible device. Saved MP4s remain downloadable.

The editor verification includes provider selection, the original and trimmed MP4s, and the explicit second-version append. [Timeline-first verification](superpowers/verification/2026-12-13-timeline-first-hyperframes.md) · [Original Hyperframes project verification](superpowers/verification/2026-12-12-hyperframes-projects.md)
