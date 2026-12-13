# Hyperframes projects

Hyperframes creates editable motion graphics from a prompt and optional images. Choose Auto, a pinned FRAME starter, or a preset from the layer style gallery. Available outputs are 1080×1920, 1920×1080 and 1080×1080 at 30 fps, for 10, 15 or 30 seconds.

Each full prompt opens a revision with its output settings and inputs. The timeline displays ready layers as they arrive. Edit them in **Properti**, use **Prompt lapisan** to revise one, or open **Tambah lapisan** to add one manually or with a prompt. A layer generation retry resumes unfinished work. Earlier layers remain editable.

Select **Render MP4** to save the current composition. **Render lapisan siap** captures the layers visible while generation continues. Each finished MP4 stays in **Video tersimpan** with playback, download and **Buka sebagai klip**. The conventional clip editor can append a specific saved export and use **Render & simpan edit** to save the edited timeline as a separate MP4.

## Local configuration

Open **Buka editor** or bookmark `/editor` to start with the prompt and an empty timeline. The first submission saves a resumable project address. Use **Gaya lapisan** to browse pinned samples from Lemo OpusCar, HyperFrames and Animate.css. Scene presets can appear as separate layers or as an expandable group. [Style source notices](../apps/web/public/hyperframes-style-notices.txt)

### Shared 9Router credential

The Python generation worker sends every new generation and automatic repair to `cx/gpt-6-luna` on 9Router with `reasoning_effort=max`. Set the router client key and base URL in a private worker env file. Its default path with the development overlay is `output/deployment/hyperframes-9router.env`. Production Compose looks for `/etc/klipmatic/hyperframes-9router.env`. On Coolify, set `HYPERFRAMES_9ROUTER_ENV_FILE` to the file's absolute host path so Docker mounts it in the Python worker.

```dotenv
HYPERFRAMES_9ROUTER_API_KEY=<Klipmatic client key from 9Router>
HYPERFRAMES_9ROUTER_BASE_URL=http://172.25.0.1:20129/v1
```

Restrict this file to the account running the worker or Compose. For the native development worker, run `ssh -NT -o ExitOnForwardFailure=yes -L 127.0.0.1:20132:127.0.0.1:20128 pos-vps` and set the base URL to `http://127.0.0.1:20132/v1`. The Docker worker on the VPS uses the bridge address shown above. [Private bridge configuration](../deploy/README.md)

Apply migrations through `packages/db/migrations/0008_hyperframe_layers.sql`. The development and production migration services include it. For a manual upgrade, pause legacy generation and render-coordinator workers before applying the migration in a transaction. Restart the matching application and workers after it completes. The migration routes outstanding automatic render jobs to source validation and preserves earlier MP4 files.

The production migration runner applies new numbered migrations once and refreshes row-security policies transactionally on each run. Reapplying the policy file is safe; it is required when upgrading an existing installation to include the new Hyperframes tables and generated-media ownership rules.

The Python worker handles `hyperframes_layers` and legacy `hyperframes_generate`. The Node coordinator handles `hyperframes_validate`, manual `hyperframes_render` for legacy revisions, and `hyperframes_export` for layer snapshots. Generation needs `DATABASE_URL`, R2 credentials and the offline font manifest. Layer generation uses streaming output from the configured 9Router endpoint. The renderer uses its pinned runtime and fonts on a private network.

Set these values on the web process:

```dotenv
HYPERFRAMES_ENABLED=true
HYPERFRAMES_APP_ORIGIN=http://localhost:3000
```

`HYPERFRAMES_APP_ORIGIN` must equal the URL origin seen by the browser, including the port. Set it explicitly behind a reverse proxy. Mutation checks do not trust arbitrary forwarded-host headers.

The Node coordinator needs `DATABASE_URL`, `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, and `HYPERFRAMES_RENDERER_URL`. Run `bun run build` and `bun run start` from `apps/hyperframes-worker`. For source development, run `bun apps/hyperframes-worker/src/main.ts` from the repository root. The renderer must report the matching runtime identity on `/health`.

For optional animated source preview, set the same `HYPERFRAMES_APP_ORIGIN`, `HYPERFRAMES_PREVIEW_ORIGIN`, and `HYPERFRAMES_PREVIEW_SECRET` on web and coordinator. The secret must contain at least 32 characters. Use a different hostname with no application cookies, for example app `http://localhost:3000` and preview `http://127.0.0.1:9021`. Use HTTPS outside loopback. Leave preview origin and secret unset for poster/MP4-only preview. Capabilities expire after five minutes and remain scoped to one sealed revision.

Start the local Compose overlay with the following command. Add a preview secret to enable animated source preview.

```sh
docker compose -f docker-compose.dev.yml -f docker-compose.hyperframes.yml up --build
```

This command is for a local development environment. It is not a production deployment configuration. Configure the existing web storage/auth settings and initialize the storage bucket as for other Klipmatic features. The Python worker reads existing provider settings from `.env`.

The renderer has no published port and belongs only to an internal Docker network. Only the coordinator bridges that network to the application's services. The renderer is non-root, read-only, has all capabilities dropped, and has bounded memory, CPU, process count and tmpfs. Chromium retains its own namespace and seccomp sandbox. The outer seccomp/AppArmor settings allow creation of Chromium's user namespaces; verify this on the intended Linux host. Hosts that forbid user namespaces must be fixed or use a compatible host. There is no `--no-sandbox` fallback.

## Pinned resources and persistence

Hyperframes/player 0.10.35, GSAP 3.14.2 and the checked-in font hashes form the rendering identity. The font manifest includes license and provenance information. Web `dev` and `build` verify/copy the 38 offline faces into an ignored public directory; no runtime font download is needed.

Saved source, response checkpoints, input snapshots, posters and MP4s use the `hyperframes/` namespace. Exclude this namespace from short-lived upload/segment lifecycle rules. The coordinator verifies storage checksums before publication and records the MP4 checksum. Image preparation holds protect inputs until durable snapshots exist. Temporary artifacts and deleted-project tombstones are retried by the coordinator's cleanup loop after 24 hours.

The SQL migration remains authoritative for immutable-publication triggers, deferred project/revision references and the input foreign key's column-specific `SET NULL`. Drizzle does not express all of those PostgreSQL features. Preserve them when creating future migrations; do not regenerate earlier applied migrations.

## Verification and troubleshooting

`apps/hyperframes-renderer/test/acceptance.mjs` runs actual isolated renders in each aspect ratio, including 30 seconds, and verifies rejection of an external resource. Set `HYPERFRAMES_RENDERER_URL` explicitly before running it. `apps/hyperframes-worker/test/setup-smoke.ts` provisions only an explicitly named local `hf_smoke_*` database and the `hyperframes-smoke` bucket. Never point integration tests at a working project database.

- If the shared provider fails, check the worker's 9Router credential and model access, then retry generation.
- An offline renderer leaves saved source available. Restore the compatible service, then retry the render.
- A changed runtime or font identity is rejected for an old revision. Restore its pinned image to rerender it; its existing MP4 remains usable.
- A draft conflict means another tab saved changes. Reload the saved draft before submitting. Polling revision status does not discard local prompt text.
- If browser encoding is unavailable, original MP4 download still works. Timeline export requires the editor's existing WebCodecs support.

The editor verification includes provider selection, the original and trimmed MP4s, and the explicit second-version append. [Timeline-first verification](superpowers/verification/2026-12-13-timeline-first-hyperframes.md) · [Original Hyperframes project verification](superpowers/verification/2026-12-12-hyperframes-projects.md)
