# Klipmatic Client-Side Rendering Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Export HyperFrames layer timelines to MP4 entirely on the user's device and publish the encoded file to Saved Videos.

**Architecture:** Preview and export share a frame-indexed canvas compositor. A browser export reserves an owner-scoped frozen snapshot, encodes it with the existing clip MP4 stack, then publishes an attempt-scoped upload. Browser evidence takes over the release gate before the legacy render queue and VPS renderer are retired.

**Tech Stack:** TypeScript, React, Canvas 2D, OffscreenCanvas, WebCodecs, Mediabunny, PostgreSQL, MinIO, Bun, Vitest, Puppeteer, GitHub Actions, Docker Compose, Coolify.

**Spec:** [Approved client-side rendering design](../specs/2026-12-15-klipmatic-client-side-rendering-design.md).

## Global Constraints

- Support 1080×1920, 1920×1080, and 1080×1080 at 30 fps for 10, 15, or 30 seconds. The layer export limit remains 105 MiB of encoded bytes.
- The current typed layer format produces silent video. The conventional clip editor uses AAC for its existing audio mix.
- The browser starts an export only on an explicit click. **Render MP4** and **Render ready layers** capture the clicked tab's edit ahead of autosave. Generation, preview, and reload produce zero final-video jobs.
- Exercise desktop Chrome and Edge, Safari on macOS and iOS, Chrome on Android, and Firefox desktop. Verify desktop Chromium, a non-Chromium browser, and a real mobile device. Record actual H.264 support and the 30-second, 48-layer result per verified target.
- Deliver owner-scoped immutable exports with playback, download, and **Open as clip**. Upload retries reuse the same encoded file. Captured edits and saved files survive the cutover and rollback.
- Use additive migrations. Run database tests against disposable PostgreSQL via `TEST_DATABASE_URL` and `DATABASE_URL`, never an application database. Commands below start at the repository root with the Bun version in `package.json` and installed lockfile dependencies.
- Cutover and rollback enforce browser-only final rendering. Production changes require authorized rollout of the reviewed release, after staging passes.

## Review Focus

- Combining accents and emoji in animated headlines stay whole and keep their timing when seeking backward. Task 1 pins the grapheme order and repeated frame.
- An expected image that fails to decode stops preparing media and releases the decoded images. A deliberately empty image slot stays transparent. Tasks 1–2 pin both cases.
- A tab closing after capturing an unsaved trim makes that exact snapshot retryable. A stale tab cannot claim or publish the replacement attempt. Tasks 3–4 pin the lease boundary.
- A staging object replaced between the checksum check and copy cannot publish. A lost finalize response resolves to the single saved file. Tasks 4–5 pin both races.
- A passing legacy staging receipt or wrong active render profile cannot authorize post-cutover deployment. Tasks 7–9 pin version, image, and runtime compatibility.

---

## File map and sequence

| Tasks | Boundary | Existing entry points |
| --- | --- | --- |
| 1–2 | Shared frame drawing, asset preparation, browser MP4 output | `LayerCanvas.tsx`, `browserExport.ts`, `packages/hyperframes/src/layers.ts` |
| 3–5 | Export intent and attempt, upload publication, editor controls | `hyperframe_exports`, HyperFrames project catch-all route, `LayerBoard.tsx`, `SavedVideos.tsx` |
| 6 | Older HTML project continuation | `revisions.ts`, `EditorPromptPanel.tsx`, existing generation controller |
| 7–9 | Browser staging evidence, cutover, renderer retirement | `run-staging-check.sh`, `release_smoke.py`, `trigger.py`, Coolify and production Compose |

Tasks 1–6 land a testable browser path with the current deployment mode available before cutover. Tasks 7–8 qualify and enable browser mode with the renderer still deployable. Task 9 removes the renderer after the browser rollout is verified.

[Verification results and release gates](../verification/2026-12-15-klipmatic-client-side-rendering.md)

### Task 1 · Put the layer preview on the shared canvas

**Files**
- Create `packages/hyperframes/src/layer-canvas.ts`, `packages/hyperframes/src/layer-canvas-media.ts`, `packages/hyperframes/test/layer-canvas.test.ts`.
- Modify `apps/web/components/hyperframes/LayerCanvas.tsx` and `apps/web/test/HyperframeStyleGallery.test.tsx`.

**Interfaces**
- Consumes `Composition`, `Layer`, and `LayerGroup` from `packages/hyperframes/src/layers.ts` and `LayerTiming` from `layer-runtime.ts`.
- Produces `activeLayerImageIds(scene: Composition, frame: number, timing?: LayerTiming): string[]` and `createLayerCanvasRenderer(context: LayerCanvasContext, scene: Composition, media: LayerCanvasMedia): { draw(frame: number, timing?: LayerTiming): void; dispose(): void }`. `LayerCanvasContext` covers DOM and offscreen 2D contexts.
- Produces `prepareLayerCanvasMedia(scene: Composition, urls: Readonly<Record<string, string>>, signal: AbortSignal): Promise<LayerCanvasMedia>`. `LayerCanvasMedia` offers `prepareFrame(frame: number, timing?: LayerTiming): Promise<void>`, `image(assetId: string): CanvasImageSource | undefined`, and `dispose(): void`.

- [ ] **Specify frame behavior.** Use a recording 2D context and `makeLayer` to build a 30 fps fixture with a headline, an optional image slot, an image starting at frame 30, and a grouped effect. Use `Intl.Segmenter` boundaries in the `Cafe\u0301 👍🏽` fixture and record `fillText`, clipping, and drawing order.

  ```ts
  expect(activeLayerImageIds(scene, 29)).toEqual([])
  expect(activeLayerImageIds(scene, 30)).toEqual(['photo'])
  expect(activeLayerImageIds(scene, 60)).toEqual([])
  expect(glyphsAtFrame30).toContain('e\u0301')
  expect(glyphsAtFrame30).toContain('👍🏽')
  expect(drawAgainAfterSeek).toEqual(drawAtFirstSeek)
  expect(groupCompositeCount).toBe(1)
  expect(separatePresentationOperations).toEqual(groupedPresentationOperations)
  ```

- [ ] **Run the red test.** `bun run test packages/hyperframes/test/layer-canvas.test.ts` fails because the shared compositor is missing.
- [ ] **Implement the frame and asset interfaces.** Port drawing order, half-open layer/group intervals, preview trim overrides, transform origins, masks, and effect curves from `layer-runtime.ts`. Composite each visible group as a unit so opacity applies once to overlapping children. Preserve `rise`, `focus`, `grain`, `snap`, `wipe`, `bounce`, and `heartbeat`. Seed grain from the frame, keep line wrapping and intentional newlines, and draw grapheme clusters as a unit. Load bundled font faces and only owned/supplied URLs. Treat `assetId: null` as transparent. Use a bounded decoded-image cache and close evicted bitmaps.
- [ ] **Wire the preview.** In `LayerCanvas`, paint the prepared frame at composition resolution and fit by CSS. Drop an earlier async frame result after a newer seek, scene change, or unmount. Keep the named controls and editable layer rows in the DOM. The gallery goes through the same canvas path. Keep `mountComposition` available for pre-cutover server renders.
- [ ] **Run the green tests.** `bun run test packages/hyperframes/test/layer-canvas.test.ts packages/hyperframes/test/layers.test.ts apps/web/test/HyperframeStyleGallery.test.tsx apps/web/test/HyperframeLayerControls.test.tsx` passes. Commit `feat: share canvas composition across layer previews`.

### Task 2 · Encode a frozen composition locally

**Files**
- Create `apps/web/lib/browserMp4.ts`, `apps/web/lib/hyperframes/encodeLayers.ts`, `apps/web/lib/hyperframes/layerEncode.worker.ts`, and `apps/web/test/encodeLayers.test.ts`.
- Modify `apps/web/lib/browserExport.ts` to delegate the shared output stage and extend `apps/web/test/browserExport.test.ts` for sink regressions.

**Interfaces**
- Consumes the Task 1 renderer and media interfaces. `Mp4Config` contains numeric `width`, `height`, and `fps`, boolean `withAudio`, and optional numeric `maxBytes`. Layer exports pass the 105 MiB limit.
- Produces `canEncodeBrowserMp4(config: Mp4Config): Promise<{ supported: boolean; reason: string | null }>` and `openBrowserMp4(canvas: HTMLCanvasElement | OffscreenCanvas, config: Mp4Config): Promise<BrowserMp4Sink>` with `addFrame(timestamp: number, duration: number): Promise<void>`, `addAudio(buffer: AudioBuffer): Promise<void>`, `finish(): Promise<Blob>`, and `cancel(): Promise<void>`.
- Produces `encodeLayerMp4(input: { document: Composition; images: Record<string, string>; signal: AbortSignal; onProgress: (frame: number, total: number) => void }): Promise<Blob>`. Inject the sink/media factories in `createLayerEncoder(runtime)` for deterministic tests. The worker and main-thread paths invoke the same loop.

- [ ] **Specify an encode and a failure.** In the fake runtime, record sink calls, make `prepareFrame` fail for a referenced image, and abort a second encode while `addFrame` is awaiting backpressure.

  ```ts
  expect(frames).toHaveLength(900)
  expect(frames.at(-1)).toEqual([899 / 30, 1 / 30])
  expect(progress.at(-1)).toEqual([900, 900])
  expect(result.type).toBe('video/mp4')
  expect(failed.finalize).not.toHaveBeenCalled()
  expect(failed.cancel).toHaveBeenCalledOnce()
  expect(failed.media.dispose).toHaveBeenCalledOnce()
  expect(aborted.framesAfterCancel).toBe(0)
  expect(outputLimit).toBe(105 * 1024 * 1024)
  ```

- [ ] **Run the red test.** `bun run test apps/web/test/encodeLayers.test.ts` fails on the missing encoder or sink interface.
- [ ] **Implement the sink.** Probe exact H.264 dimensions and cadence with Mediabunny. Keep AAC capability checks for the conventional editor when audio is present. Use `CanvasSource` and the existing MP4 container. Bound the layer output by checking the high-water output offset of Mediabunny `StreamTarget` before allocating or writing beyond the limit. Preserve the conventional editor's buffer output behavior and `exportClipMp4` interface. [Mediabunny CanvasSource](https://mediabunny.dev/api/CanvasSource) · [StreamTarget](https://mediabunny.dev/api/StreamTarget)
- [ ] **Implement the exporter.** Render integer frame indices from zero through `duration * fps - 1`, use `index / fps` and `1 / fps` timestamps, await the write before reusing the surface, and release on success, abort, or error. Start the offscreen worker when its font, effects, and encoder support match the main path. Use the bounded main-thread loop otherwise, yielding between batches. Capability and device-capacity failures return before a file is published.
- [ ] **Run the green tests.** `bun run test apps/web/test/encodeLayers.test.ts apps/web/test/browserExport.test.ts` passes with conventional audio and silent layer output. Commit `feat: encode layer snapshots in the browser`.

### Task 3 · Reserve the snapshot and lease the browser attempt

**Files**
- Create `packages/db/migrations/0010_browser_layer_exports.sql`, `apps/web/lib/hyperframes/exportMode.ts`, `apps/web/lib/hyperframes/browserExportTypes.ts`, `apps/web/lib/hyperframes/browserLayerExports.ts`, and `apps/web/test/browserLayerExports.test.ts`.
- Modify `packages/db/src/schema.ts`, `apps/web/lib/hyperframes/exports.ts`, and `apps/web/app/api/hyperframes/projects/[[...path]]/route.ts`.

**Interfaces**
- Consumes `validComposition`, `authorizeLayerImages`, `lockProject`, `reserveRequest`, `finishRequest`, and the existing layer asset route.
- Produces `hyperframeExportMode(): 'legacy' | 'browser' | 'paused'` from the server's `HYPERFRAMES_EXPORT_MODE`. Default to `legacy` before cutover. Invalid values use `paused`. Browser mutation routes require `browser` mode.
- Produces `beginBrowserLayerExport(sql: Sql, userId: string, projectId: string, revisionId: string, input: BeginLayerExport): Promise<BrowserLayerClaim>` and `retryBrowserLayerExport(sql: Sql, userId: string, projectId: string, exportId: string, requestKey: string): Promise<BrowserLayerClaim>`, where `BeginLayerExport = { document: Composition; requestKey: string }`.
- Produces `browserLayerExportStatus(sql: Sql, userId: string, projectId: string, exportId: string): Promise<BrowserLayerStatus>` and `updateBrowserLayerLease(sql: Sql, userId: string, projectId: string, exportId: string, leaseId: string, action: 'renew' | 'cancel'): Promise<BrowserLayerStatus>`. Public `state` values are `active`, `retryable`, and `ready` with `exportId`, `revisionId`, and, when ready, the saved-video URLs. A `claimed` result additionally returns the private `leaseId`, `expiresAt`, authorized `document`, and same-origin `images` map. The status result never carries the lease token.
- API under `/api/hyperframes/projects/:projectId` uses `POST /revisions/:revisionId/layers/browser-export`, `GET /exports/:exportId/browser`, and `POST /exports/:exportId/browser/{retry,renew,cancel}`. Project export listings include enough browser state to offer an explicit retry after reopening.

- [ ] **Specify ownership and takeover.** In the `freshDb` test, save a 150-frame headline then claim using the unsaved 90-frame trim. Issue a duplicate claim, expire the SQL lease explicitly, and retry from a new request key. Add an upgrade fixture using `freshDb('0010')`, insert a published export, apply `0010`, and check that its snapshot hash and video key match the original.

  ```ts
  expect(first).toMatchObject({ state: 'claimed', document: { layers: [{ end: 90 }] } })
  expect(second).toMatchObject({ state: 'active', exportId: first.exportId })
  expect(second).not.toHaveProperty('leaseId')
  expect(retry).toMatchObject({ state: 'claimed', document: { layers: [{ end: 90 }] } })
  expect(retry.leaseId).not.toBe(first.leaseId)
  await expect(staleRenewal).rejects.toMatchObject({ code: 'EXPORT_LEASE_LOST' })
  await expect(visitorRead).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(renderJobs).toEqual([])
  ```

- [ ] **Run the red test.** `bun run test apps/web/test/browserLayerExports.test.ts` fails on the missing lease API. Use the same disposable database setup as `hyperframesLayers.test.ts`.
- [ ] **Add the lease schema and API.** Add `browser_layer_export boolean not null default false`, `browser_lease_id uuid`, and `browser_lease_expires_at timestamptz` to `hyperframe_exports` without rewriting published rows. Retain the existing snapshot uniqueness and immutability. Acquire a 120-second lease under the project lock, renew it from the client every 30 seconds, and increment `attempt` on takeover. Accept the same request receipt only while it describes the current attempt. Expose an expired or canceled export as retryable with its frozen document intact. Authorize only referenced owned, ready assets and the saved revision's dimensions. Use the existing origin check and body limit. The new API performs no queue insertion.
- [ ] **Run the green tests.** `bun run test apps/web/test/browserLayerExports.test.ts apps/web/test/hyperframesLayers.test.ts apps/web/test/hyperframesRoutes.test.ts` passes on a fresh database and an upgrade from migration `0009`. Commit `feat: reserve browser export snapshots and leases`.

### Task 4 · Publish the encoded MP4 once

**Files**
- Create `apps/web/lib/hyperframes/browserLayerUpload.ts` and `apps/web/test/browserLayerUpload.test.ts`.
- Modify the HyperFrames catch-all route and `apps/web/lib/hyperframes/browserSave.ts`. Reuse storage primitives in `apps/web/lib/r2.ts`.

**Interfaces**
- Consumes the Task 3 attempt and saved-video status contract, `signedR2Put`, `inspectR2Upload`, `publishR2Video`, and `signedR2Get`.
- Produces `reserveBrowserLayerUpload(sql: Sql, userId: string, projectId: string, exportId: string, input: { leaseId: string; bytes: number; sha256: string }): Promise<{ exportId: string; uploadUrl: string | null }>` and `completeBrowserLayerUpload(sql: Sql, userId: string, projectId: string, exportId: string, leaseId: string): Promise<{ exportId: string }>`.
- Add `POST /exports/:exportId/browser/upload` and `/complete`. Extract `uploadBrowserMp4(uploadUrl: string, file: Blob, options: { signal?: AbortSignal; onProgress?: (fraction: number) => void }): Promise<void>` in `browserSave.ts` for the existing timeline save flow and Task 5.

- [ ] **Specify publication races.** Mock the existing storage primitives against real test rows. Cover zero/oversized files, a claimed byte mismatch, a changed object ETag between inspection and copy, an expired lease, and a lost finalize response. For a valid 10-second portrait MP4, inject probe results with 300 packets at 30 fps, 1080×1920, H.264, and no audio.

  ```ts
  await expect(overLimit).rejects.toMatchObject({ code: 'INVALID_EXPORT' })
  await expect(changedObjectCompletion).rejects.toMatchObject({ code: 'EXPORT_INTEGRITY' })
  await expect(expiredCompletion).rejects.toMatchObject({ code: 'EXPORT_LEASE_LOST' })
  expect(await completeAgain()).toEqual({ exportId })
  expect(publishedRows).toHaveLength(1)
  expect(mediaAssetRows).toHaveLength(1)
  expect(publishedRows[0]).toMatchObject({ status: 'ready', sha256: expectedChecksum })
  ```

- [ ] **Run the red test.** `bun run test apps/web/test/browserLayerUpload.test.ts` fails on the missing signed-upload handler.
- [ ] **Transfer and publish.** Bind the staging key and final `exports/{exportId}/{leaseId}/{sha256}.mp4` object to the current attempt within the existing private namespace. Renew a URL only for the same byte size and SHA-256. Verify the actual object and copy with the checked ETag. Use Mediabunny MP4 track metadata and packet timestamps to check one silent AVC video track, authorized geometry and cadence, and duration within one frame. Publish under the project lock only when the same lease is current. Commit the ready row, one media asset, and removal of the artifact GC marker together. A repeated finalize for an already accepted attempt returns its saved ID. Mark failed, stale, and canceled staging objects for existing cleanup.
- [ ] **Run the green tests.** `bun run test apps/web/test/browserLayerUpload.test.ts apps/web/test/browserLayerExports.test.ts apps/web/test/browserExport.test.ts` passes. Commit `feat: publish browser-rendered MP4s to saved videos`.

### Task 5 · Connect the layer editor to local export and save recovery

**Files**
- Create `apps/web/components/hyperframes/useBrowserLayerExport.ts` and `apps/web/test/LayerBrowserExport.test.tsx`.
- Modify `apps/web/app/editor/page.tsx`, `apps/web/components/hyperframes/HyperframeEditor.tsx`, `apps/web/components/hyperframes/LayerBoard.tsx`, `apps/web/components/hyperframes/SavedVideos.tsx`, `apps/web/components/hyperframes/layerEditorClient.ts`, `apps/web/components/hyperframes/layerEditor.module.css`, and `apps/web/app/api/hyperframes/projects/[[...path]]/route.ts`.

**Interfaces**
- `useBrowserLayerExport(projectId: string, revisionId: string)` returns `{ state, render(document: Composition), retry(exportId: string), retrySave(), cancel(), download() }`. Async actions return `Promise<void>`. `state.phase` is `idle`, `preparing`, `rendering`, `saving`, `saved`, `active-elsewhere`, or `failed`. `rendering` carries `{ frame, total }`, `saved` carries `exportId`, and `failed` carries `{ failedAt, reason, file?: Blob }`, where `failedAt` is `preparing`, `rendering`, or `saving`.
- Consumes Task 2 `encodeLayerMp4`, Task 3 mode, claims and lease endpoints, and Task 4 upload and complete endpoints. The server page passes the mode to the editor. `LayerBoard` reads `editor.current()` synchronously in the click callback.

- [ ] **Specify click and recovery.** Mock the lease API and encoder. Change a headline in a dirty edit, click **Render ready layers**, and publish a late layer before the mock finishes. Reject the first upload and retry. Simulate a cancel with a lost finalize reply and a subsequent `ready` status.

  ```ts
  expect(claimedDocument.layers.map(layer => layer.id)).toEqual(['headline'])
  expect(claimedDocument.layers[0]).toMatchObject({ text: 'Unsaved headline' })
  expect(encodeLayerMp4).toHaveBeenCalledOnce()
  expect(retriedFile).toBe(originalFile)
  expect(screen.getByRole('button', { name: 'Download MP4' })).toBeEnabled()
  expect(finalStateAfterCancel).toMatchObject({ phase: 'saved', exportId })
  expect(legacyRenderPosts).toEqual([])
  ```

- [ ] **Run the red test.** `bun run test apps/web/test/LayerBrowserExport.test.tsx` fails on the legacy queue call or missing local lifecycle.
- [ ] **Wire the lifecycle.** Freeze the document at the click after any active trim gesture has committed. Probe, claim, renew the lease while encoding/uploading, and present real frame progress. Keep the Blob until the editor closes. **Retry save** reclaims the same snapshot if its lease expired and reuses the Blob. **Retry render** uses the server's frozen snapshot. In a second tab, show ownership/status and offer retry only after release. Cancel the local worker or upload and query the server before reporting the outcome. Stop renewal and local work on navigation without auto-restarting. Use the existing Saved Videos delivery and clip actions, and replace its server retry in browser mode with navigation to the matching layer revision and export action. A page load or navigation alone leaves the export idle.
- [ ] **Run the green tests.** `bun run test apps/web/test/LayerBrowserExport.test.tsx apps/web/test/HyperframeLayerControls.test.tsx apps/web/test/HyperframeEditor.test.tsx apps/web/test/hyperframesRoutes.test.ts` passes, including an unsupported device and a paused export. Commit `feat: connect manual layer export and save recovery`.

### Task 6 · Bring older HTML projects into the browser workflow

**Files**
- Modify `apps/web/lib/hyperframes/revisions.ts`, `apps/web/app/api/hyperframes/projects/[[...path]]/route.ts`, `apps/web/components/hyperframes/EditorPromptPanel.tsx`, `apps/web/components/hyperframes/useHyperframeProject.ts`, `apps/web/test/hyperframesProjects.test.ts`, and `apps/web/test/HyperframeEditor.test.tsx`.

**Interfaces**
- Produces `createLegacyEditableCopy(sql: Sql, userId: string, projectId: string, legacyRevisionId: string, requestKey: string): Promise<SubmittedRevision>` at `POST /projects/:projectId/revisions/:legacyRevisionId/editable-copy` under the HyperFrames API prefix.
- Consumes the existing `insertRevision` input snapshot copy branch and `startLayerGeneration`. The result contains `layered: true`, the new `revisionId`, and a generation job ID.

- [ ] **Specify legacy continuation.** Start from a legacy revision with a saved source and image snapshot. Click **Create editable copy** and repeat its request key. Repeat the database test for an unfinished legacy source and exercise a cross-owner request.

  ```ts
  expect(copy).toMatchObject({ layered: true, revisionId: expect.any(String) })
  expect(copy.revisionId).not.toBe(legacy.id)
  expect(copyInputs[0].snapshot_key).toBe(originalInputs[0].snapshot_key)
  expect(copyJobs.map(job => job.type)).toEqual(['hyperframes_layers'])
  expect(originalAfterCopy.video_key).toBe(legacy.video_key)
  await expect(anotherOwnersRequest).rejects.toMatchObject({ code: 'NOT_FOUND' })
  ```

- [ ] **Run the red test.** `bun run test apps/web/test/hyperframesProjects.test.ts apps/web/test/HyperframeEditor.test.tsx` fails on the missing action or route.
- [ ] **Implement the explicit copy.** Use the original revision's stored prompt, style metadata, dimensions, and owned input snapshots. Preserve the project title and live draft. Use the existing snapshot reuse logic and ask for a replacement when a referenced asset is unavailable. Adapt the old panel to open the new layered revision and describe that it is an editable copy. Keep original preview/video and conventional clip links. In browser or paused mode, old server render and retry routes return `BROWSER_EXPORT_REQUIRED` or `EXPORTS_PAUSED`. A registered legacy preview continues to use the existing isolated gateway.
- [ ] **Run the green tests.** `bun run test apps/web/test/hyperframesProjects.test.ts apps/web/test/HyperframeEditor.test.tsx apps/web/test/hyperframesRoutes.test.ts apps/web/test/hyperframesTimeline.test.ts` passes. Commit `feat: create browser-editable copies of older projects`.

### Task 7 · Qualify browser exports in isolated CI staging

**Files**
- Create `apps/web/scripts/staged-browser-export.mjs`, `apps/web/scripts/stage-loopback-proxy.mjs`, `apps/downloader/scripts/fixtures/browser-smoke.mp4`, and `docs/superpowers/verification/2026-12-15-client-side-rendering.md`.
- Modify `package.json`, `bun.lock`, `apps/web/lib/supabase/server.ts`, `apps/web/middleware.ts`, `deploy/docker-compose.staging.yml`, `deploy/run-staging-check.sh`, `.github/workflows/coolify.yml`, `apps/downloader/scripts/release_smoke.py`, `apps/downloader/tests/test_release_smoke.py`, `deploy/trigger.py`, `.github/tests/test_deploy_trigger.py`, and `.github/tests/test_coolify_deployment.py`.

**Interfaces**
- The staging script adds `KLIPMATIC_RELEASE_PROFILE=browser-compat`. Its V2 receipt contains `schema_version: 2`, `profile: 'browser-compat'`, `revision`, `status`, `images`, and `smoke` with `revision`, `deployment_id`, `status`, `stage: 'browser_export.verify'`, `probe_job_id`, `export_id`, `sha256`, `width: 1080`, `height: 1920`, `frame_count: 300`, and `server_render_jobs: 0`. `images` is the fixed current 11-service set with exact revision, image IDs, and registry digests. V1 remains accepted before the production switch.
- `release_smoke.py --mode browser-storage` returns the worker probe job ID and verified checksum for a pre-encoded private MP4 fixture, with stage `browser_storage.verify`. It uses the current registered smoke owner, deterministic fixture IDs, and scoped cleanup. It queues no final-video render job. Run the existing V1 smoke only for a verified V1 deployment during the transition.

- [ ] **Specify staging and gate behavior.** Add Python tests using a passing V2 receipt, a receipt with a wrong SHA or image set, and one with `server_render_jobs: 1`. Test that `browser-storage` submits one `probe_asset` job and that an upload checksum mismatch fails verification.

  ```python
  assert set(verify_staging(browser_receipt, revision)) == set(SERVICES)
  assert browser_receipt['smoke']['frame_count'] == 300
  with self.assertRaises(SystemExit):
      verify_staging({**browser_receipt, 'smoke': {**browser_receipt['smoke'], 'server_render_jobs': 1}}, revision)
  assert submitted_job_types == ['probe_asset']
  assert storage_report.stage == 'browser_storage.verify'
  ```

- [ ] **Run the red tests.** `python -m unittest discover -s .github/tests -v` and `uv run --directory apps/downloader --locked pytest -q tests/test_release_smoke.py` fail on the missing V2 contract or probe-only mode.
- [ ] **Set up a private browser runner.** Use the repo's pinned Chrome for Testing from `apps/downloader/browser-runtime/runtime-lock.json` and its existing Puppeteer version `25.10.0` as a direct dev dependency for the runner. Run Chrome and the loopback proxy in a disposable helper attached to the private stage project network. Bind `http://127.0.0.1:3107` within that helper only and preserve zero Docker published ports. Forward app and auth paths to the staged gateway, and the staged bucket path to MinIO with the original signed Host. In browser staging set the app and upload origins to this loopback address. Use the generated Supabase anon key for server auth at runtime, with the current public value as the production fallback. Provision a disposable staging GoTrue user, sign in against that staging origin using `@supabase/ssr`, and place its scoped `klipmatic-auth` cookies in the test browser. Block requests outside the staging origin and use the editor's polling path when realtime is unavailable. [Trustworthy loopback origins](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Secure_Contexts#potentially_trustworthy_origins) · [Puppeteer launch](https://pptr.dev/api/puppeteer.puppeteernode.launch)
- [ ] **Exercise the actual editor.** Create an owned portrait scene through the real app API with a deterministic title, image and effect. Click **Render MP4** on the staged web image, wait for Saved Videos, download and inspect the 300-frame MP4, and confirm the owner and a different stage account have the expected access. Verify the `media_assets` row and zero project jobs of type `hyperframes_render` or `hyperframes_export`. Use the retained, isolated DOM renderer on a separate synthetic regression fixture for reference frames. Compare geometry, text wrapping, and effect timing with the shared preview and decoded MP4. Cover every output shape, both style presentations, a conventional AAC clip, and a 900-frame reference with 48 layers and an image at the existing input limit. Record real mobile and non-Chromium outcomes in the verification file.
- [ ] **Switch the smoke contract in a compatible sequence.** Implement strict V2 validation before the workflow emits V2 receipts for deployment. Retain known progress fields on timeout. Production mode verifies its worker probe and stored fixture bytes without launching a browser or encoding a file there. Keep the V1/V2 transition limited to known profiles, and verify the receipt before the workflow reads SSH deployment credentials.
- [ ] **Run the green tests and isolated smoke.** Run both commands from the red step and `KLIPMATIC_RELEASE_PROFILE=browser-compat bash deploy/run-staging-check.sh "$REVISION" klipmatic-stage-client "$STAGING_ENV_FILE"` against locally available, revision-tagged staging images. Expect the exact V2 receipt, `browser_export.verify`, and `server_render_jobs: 0`. Commit `ci: qualify browser exports before production deployment`.

### Task 8 · Cut over pending renders without reopening the server queue

**Files**
- Create `packages/db/migrations/0011_client_render_cutover.sql` and `apps/web/test/clientRenderCutover.test.ts`.
- Modify `packages/db/src/schema.ts`, `deploy/trigger.py`, `deploy/README.md`, `.github/tests/test_deploy_trigger.py`, and existing legacy export tests in `apps/web/test/hyperframesLayers.test.ts` and `apps/web/test/hyperframesRoutes.test.ts`.

**Interfaces**
- Existing frozen rows with no complete file can become retryable `browser_layer_export` rows with no active lease. Published exports retain their IDs, paths, and bytes. Old job records remain queryable at terminal status.
- The host trigger validates V2 and configures `HYPERFRAMES_EXPORT_MODE=browser` for cutover. A host-side `minimum_receipt_version: 2` setting rejects V1 before the cutover migration runs. Paused mode disables export mutations while preserving download and project reads.

- [ ] **Specify the upgrade from 0010.** Seed a running legacy render, a queued layered export with unsaved text, a published export, and unfinished legacy validation. Verify the migration refuses while an old claim is running, then rerun after it settles. Keep the existing legacy contract tests on a pre-cutover fixture where they specifically exercise retired queue behavior. Add a trigger test that rejects a valid V1 receipt when the host minimum is V2, before pulling any images.

  ```ts
  await expect(applyCutoverWithRunningClaim()).rejects.toThrow()
  expect(retryableRow).toMatchObject({ id: originalId, snapshot: originalSnapshot, status: 'failed', browser_layer_export: true })
  expect(publishedAfter.video_key).toBe(publishedBefore.video_key)
  expect(pendingOldJob.status).toBe('failed')
  await expect(enqueueServerExportAfterCutover()).rejects.toThrow()
  ```

- [ ] **Run the red tests.** `bun run test apps/web/test/clientRenderCutover.test.ts` and `python -m unittest discover -s .github/tests -v` fail on the missing cutover migration or host minimum-version enforcement.
- [ ] **Migrate and gate entry points.** Drain both existing claimers under the documented deploy lock, and make the migration fail if a legacy render or validation claim survives. In one transaction, transition outstanding old final-render jobs to `failed`, preserve their rows, and mark unpublished layered snapshots retryable. Keep unfinished HTML sources readable or eligible for **Create editable copy**. Add a database guard against new or requeued `hyperframes_export`, `hyperframes_render`, and `hyperframes_validate` jobs. Preserve existing media, typed generation jobs, and terminal records. Install the compatible trigger and set the minimum V2 receipt policy before authorizing the first cutover migration. Verify the retiring job paths are rejected by old tabs, the API, and PostgreSQL.
- [ ] **Qualify the recovery path.** Document rollback to another staging-verified browser build that reads `0010`/`0011` rows. For a first release with no such target, rehearse `paused` mode on the current build and continue serving Saved Videos. Retain the post-cutover database guard across recovery. The rehearsal and live activation are separate operations.
- [ ] **Run the green tests.** Run both red commands plus `bun run test apps/web/test/hyperframesLayers.test.ts apps/web/test/hyperframesRoutes.test.ts`. Rehearse migration and recovery in `browser-compat` staging and verify the same frozen snapshot can be explicitly retried after restoring browser mode. Commit `feat: cut over final render requests to the browser`.

### Task 9 · Retire the renderer service after browser verification

**Files**
- Modify `apps/hyperframes-worker/src/main.ts`, `docker-compose.production.yml`, `docker-compose.build.yml`, `docker-compose.hyperframes.yml`, `deploy/docker-compose.coolify.yml`, `deploy/docker-compose.staging.yml`, `deploy/build-production.sh`, `deploy/build_release_image.py`, `deploy/run-staging-check.sh`, `.github/workflows/coolify.yml`, `deploy/trigger.py`, `deploy/README.md`, `docs/hyperframes.md`, and the deployment tests.

**Interfaces**
- `HYPERFRAMES_WORKER_MODE=preview-cleanup` starts the existing isolated preview gateway when configured and runs artifact cleanup with no renderer URL or render claimers.
- V2 `profile: 'browser-only'` proves the same browser smoke as Task 7 with the fixed 10-service image set. The compatibility profile remains eligible for an authorized browser-only rollback when its browser proof and database version match. Runtime retention recognizes previous renderer repository tags even after the active build matrix drops that service.

- [ ] **Specify a renderer-free release.** Add tests for exact profile-specific service sets, a missing expected image, an extra/inactive renderer in browser-only staging, and protection of historical renderer tags that still have a container reference.

  ```python
  assert 'hyperframes-renderer' not in verify_staging(browser_only_receipt, revision)
  assert len(verify_staging(browser_only_receipt, revision)) == 10
  with self.assertRaises(SystemExit):
      verify_staging(browser_only_receipt_with_renderer, revision)
  assert referenced_renderer_tags_removed == []
  ```

- [ ] **Run the red tests.** `python -m unittest discover -s .github/tests -v` fails on the unknown profile or old image set.
- [ ] **Remove the runtime dependency.** Run the slim coordinator as preview/cleanup only. Remove the renderer and both optional replicas from runtime Compose, build targets, the active Coolify matrix, and the runner's readiness checks. Implement fixed per-profile image sets and stage identity validation, keeping renderer source and the historical image repository available for earlier verification and an authorized compatible rollback. Keep the retirement cleanup scoped to that Compose project and check container/image references before removing obsolete renderer tags. Preserve database and media volumes.
- [ ] **Run the green tests and release qualification.** `python -m unittest discover -s .github/tests -v`, `bun run test`, `bun run typecheck`, and `bun run build` pass. Run the stage smoke with `KLIPMATIC_RELEASE_PROFILE=browser-only` and the server renderer absent. Verify the evidence, preview/cleanup health, saved video delivery and access from older project links. Record the desktop and real-device outcomes and the rollback rehearsal in the verification file. Commit `ci: retire the VPS renderer after browser export qualification`.
