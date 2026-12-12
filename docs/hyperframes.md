# Hyperframes projects

Hyperframes creates silent motion graphics from a prompt and optional images. Choose Auto or one of 13 pinned FRAME starters. The supported outputs are 1080×1920, 1920×1080 and 1080×1080 at 30 fps, for 10, 15 or 30 seconds. Generation and rendering run as background jobs; the interface reports their actual stages.

Each submission freezes its prompt, starter guidance, output settings and image snapshots in a new revision. An earlier version stays available after a failure. Render retries use the sealed source and the same runtime/font identity. A generation retry creates a new revision and may make another paid provider request. An ambiguous provider request is never silently billed again.

`Unduh MP4 asli` downloads the server-rendered video. `Edit di timeline` opens that revision's independent edit. Later generations do not replace existing timeline edits. `Tambahkan v…` explicitly appends another ready revision; a differing aspect ratio fits inside the current output. `Ekspor edit MP4` encodes the timeline in the browser and does not replace the original. Generated clips have no fabricated transcript, captions or audio; add music or overlays in the editor.

## Local configuration

Apply `packages/db/migrations/0006_hyperframes.sql` after migrations 0000 through 0005, then apply the updated `packages/db/sql/900_rls.sql` wherever RLS is enabled. The development migration service includes 0006. Use a transaction when applying this migration manually.

The production migration runner applies new numbered migrations once and refreshes row-security policies transactionally on each run. Reapplying the policy file is safe; it is required when upgrading an existing installation to include the new Hyperframes tables and generated-media ownership rules.

The Python worker handles `hyperframes_generate`; the Node worker handles only `hyperframes_render`. Both use the existing PostgreSQL queue. Generation uses existing `LLM_*`, then legacy `NEBIUS_*`, then the owner's encrypted BYOK settings. It needs `DATABASE_URL`, R2 credentials and the offline font manifest. Never pass provider, database or storage credentials to the renderer.

Set these values on the web process:

```dotenv
HYPERFRAMES_ENABLED=true
HYPERFRAMES_APP_ORIGIN=http://localhost:3000
```

`HYPERFRAMES_APP_ORIGIN` must equal the URL origin seen by the browser, including the port. Set it explicitly behind a reverse proxy. Mutation checks do not trust arbitrary forwarded-host headers.

The Node coordinator needs `DATABASE_URL`, `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, and `HYPERFRAMES_RENDERER_URL`. Run `bun run build` and `bun run start` from `apps/hyperframes-worker`. For source development, run `bun apps/hyperframes-worker/src/main.ts` from the repository root. The renderer must report the matching runtime identity on `/health`.

For optional animated source preview, set the same `HYPERFRAMES_APP_ORIGIN`, `HYPERFRAMES_PREVIEW_ORIGIN`, and `HYPERFRAMES_PREVIEW_SECRET` on web and coordinator. The secret must contain at least 32 characters. Use a different hostname with no application cookies, for example app `http://localhost:3000` and preview `http://127.0.0.1:9021`. Use HTTPS outside loopback. Leave preview origin and secret unset for poster/MP4-only preview. Capabilities expire after five minutes and remain scoped to one sealed revision.

After setting a preview secret in `.env`, the optional local Compose overlay is:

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

- A missing provider key produces an actionable generation failure. Save a key through existing API-key settings or configure the operator provider, then use the explicit generation retry.
- An offline renderer leaves saved source available. Restore the compatible service, then retry the render.
- A changed runtime or font identity is rejected for an old revision. Restore its pinned image to rerender it; its existing MP4 remains usable.
- A draft conflict means another tab saved changes. Reload the saved draft before submitting. Polling revision status does not discard local prompt text.
- If browser encoding is unavailable, original MP4 download still works. Timeline export requires the editor's existing WebCodecs support.

See the [dated verification report](superpowers/verification/2026-12-12-hyperframes-projects.md) for measured results and remaining environment prerequisites. No performance promise is implied by a style sample.
