# Hyperframes Projects Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking. This environment has no subagent tool; execute in this session and perform a separate final self-review.

**Goal:** Generate real Hyperframes motion-graphics videos from prompts, with 13 optional style starters, immutable revisions, MP4 downloads, and explicit handoff to the existing timeline.

**Architecture:** Python generates and checkpoints composition bundles using existing LLM credentials. A type-filtered Node coordinator validates and renders through a credential-free runtime; PostgreSQL tracks immutable inputs, publication, and leases. Next.js provides the project workspace, while the existing asset-based timeline edits rendered revisions independently.

**Tech Stack:** Next.js 15, React 19, TypeScript, Bun 1.3.13, PostgreSQL/Drizzle, Python, S3-compatible storage, pinned Hyperframes 0.10.35, Chromium, FFmpeg.

**Spec:** [Approved design](../specs/2026-12-12-hyperframes-projects-design.md).

## Execution status

Implementation is complete in the attached worktree. The final production build, focused feature checks, Linux fixture renders, source-preview boundaries and actual edited MP4 exports passed. See the [verification report](../verification/2026-12-12-hyperframes-projects.md) for measured results, baseline suite failures and the antislop gate.

The original per-task commit boundaries are consolidated into one integrated feature commit after acceptance verification. No push, merge, publish or deployment is authorized. A live provider run, a fresh URL-clipping smoke run and a completed cold coordinator dependency-install build remain pending; fixture success is not provider verification.

## Global Constraints

- Duration: 15 seconds by default; 10, 15, or 30 seconds.
- Output: 9:16 at 1080×1920 by default; 16:9 at 1920×1080 and 1:1 at 1080×1080; 30fps.
- Auto from prompt by default; all 13 specified FRAME starters remain optional.
- No generated narration/music; initial generated media is silent.
- Prompt limit 4,000 characters, at most five PNG/JPEG/WebP inputs of 10 MiB each, at most eight scenes, generated text at most 256 KiB.
- One initial model generation and at most one automatic repair per revision; explicit generation retry creates a new revision.
- One active generation/render pipeline per project. Render retry uses sealed source and makes no new model call.
- Preserve published source, durable input snapshots, and render artifacts until project deletion. Temporary results expire after 24 hours.
- Generated HTML never executes on the application origin; no server-side evaluation of model code, production no-sandbox fallback, or renderer cloud credentials.
- Preserve existing URL clipping, legacy defaults, and user changes outside this worktree. Do not push, publish, merge, or deploy.
- Antislop during mode. Use the approved mockup and existing brand; no invented claims/assets or em dashes in new UI/copy/comments. Complete and record the Delivery Gate.
- Work in `codex/hyperframes-projects` at `C:/Users/rioju/.codex/worktrees/hyperframes-projects/klipmatic`.

## Review Focus

- A concurrent tab submits or saves stale draft state: return a recoverable conflict; never silently overwrite a draft or double-charge. Task 3 tests version and request-key conflicts.
- A worker finishes after losing its lease: reject its writes and artifact publication. Task 5 tests stale completion against a replacement claim.
- An old upload expires while a queued revision needs it: hold preparation inputs, snapshot them, and release holds on terminal failure. Tasks 3 and 4 test deletion/expiry races and recovery.
- A user adds a landscape revision into an edited portrait timeline: preserve existing edits and output, fitting only the added asset. Task 6 tests geometry and persisted edit independence.
- A composition tries an encoded traversal, remote resource, nested scene reference, or opaque-frame message spoof: reject it or keep it inside its own bundle. Tasks 1 and 8 test bundle paths, resource policy, and frame identity.

## File Structure and Design Direction

- `packages/hyperframes/`: shared contracts, bundle validation, versioned starter metadata and FRAME guidance; no server credentials.
- `apps/hyperframes-renderer/`: bounded local staging, runtime adapter, isolated render service, and resource policy.
- `apps/hyperframes-worker/`: PostgreSQL claim/heartbeat, preflight/render coordination, S3 publication, and cleanup.
- `apps/downloader/app/hyperframes/`: generation contract, prompt assembly, durable input preparation, response checkpointing, and repair handling.
- `apps/web/lib/hyperframes/`: owner-scoped project/revision service, DTOs, draft/version handling, and timeline import.
- `apps/web/components/hyperframes/`: prompt composer, starter samples/gallery, project workspace, revision history, preview, and state hook. Split by responsibility rather than building one large component.
- `apps/web/app/hyperframes/new/page.tsx` and project type dispatch: actual user entry and saved workspace.
- `apps/web/components/hyperframes/DESIGN.md`: direction and written visual reasons. Dark surfaces reduce competition with the preview; cream text preserves existing identity; lime marks the primary action/selection. Existing display/body fonts maintain continuity. Comparable starter cards use equal frames so palette/type differences are legible. Modal elevation separates selection from the workspace. Generous preview space contrasts with compact form controls. The repeated trim-line/frame motif belongs to video editing. ENERGY 2 / RHYTHM 2 / MOTION 1 applies to UI chrome, not video content.
- `docs/superpowers/verification/2026-12-12-hyperframes-projects.md`: measured runtime/browser evidence, per-control click-through, review outcome, and antislop report.

## Local Verification Setup

The host has Node 24.23.0 and Python 3.14, but Bun, PostgreSQL, Docker, and an installed WSL distribution were not found. Use Bun 1.3.13 via npm exec, a task-local PostgreSQL instance on a distinct port, and task-local Python dependencies. Never point destructive test fixtures at an application or remote database. Linux container verification remains required; do not claim a Docker run from inspection alone.

In commands below, `bun` means the pinned binary, or `npm exec --yes --package=bun@1.3.13 -- bun`. Record actual commands and outcomes in the execution ledger. Backend test services and artifacts belong in this plan's ignored workspace. No global tool configuration changes are required.

### Task 1: Shared contracts and a real, bounded Hyperframes runtime

**Files:** Create `packages/hyperframes/package.json`, `src/contracts.ts`, `src/bundle.ts`, `src/index.ts`, `test/bundle.test.ts`; create `apps/hyperframes-renderer/package.json`, `src/runtime.ts`, `src/resourcePolicy.ts`, `src/server.ts`, `test/runtime.test.ts`, `test/fixtures/composition/index.html`, `Dockerfile`; update `bun.lock`.

**Interfaces:** Produce `OutputSettings = { width: number; height: number; fps: 30; duration: 10 | 15 | 30 }`, `SourceBundle = { version: 1; files: Record<string, string>; assets: BundleAsset[]; output: OutputSettings }`; `validateBundle(input: unknown): SourceBundle`; `runComposition(request: RenderRequest, options: RuntimeOptions): Promise<RenderResult>`; `RenderRequest = { bundle: SourceBundle; stage: 'validate' | 'render' }`. Bundle assets carry a relative path, MIME type, SHA-256, and bounded base64 bytes. Results contain source hash, poster, probe metadata, and MP4 only for render. Shared validation never accepts object-store keys or arbitrary commands from a browser.

- [x] Write bundle/policy tests first: `expect(() => validateBundle(traversal)).toThrow()`, including `../`, encoded separators, drive paths, duplicate normalized paths, oversized inputs, and missing entry point; assert 1080×1080/30fps/15 seconds survives valid parsing. Test remote requests are denied and only the assigned bundle path is served.
- [x] Run `bun run test packages/hyperframes/test apps/hyperframes-renderer/test`; expect missing-module failures before implementation.
- [x] Implement contracts, structural/byte/dimension checks, and a fixed runtime adapter. Inspect pinned Hyperframes exports/help before choosing calls. Bundle offline runtime/fonts; never install packages from generated files. Keep generated scripts inside sandboxed Chromium, enforce isolated loopback resources, fresh profiles, deadlines, output limits, and cleanup. If the CLI forces unsafe launch flags, use its public compilation/runtime boundary with a controlled browser driver and record the decision.
- [x] Render the trusted fixture and probe it: assert H.264/yuv420p, 30fps, selected dimensions, duration within one frame, silent audio, and changing frames. Repeat seeks and reject missing assets. Run the service sandbox checks in a Linux container when available; record capability gaps honestly.
- [x] Include this task and its verified checks in the integrated feature commit described above.

### Task 2: Source-free project schema, catalogue, and queue routing

**Files:** Modify `packages/db/src/schema.ts`, migration metadata/wiring, `packages/db/sql/900_rls.sql`, `packages/db/test/helpers.ts`, `apps/downloader/tests/conftest.py`, `apps/downloader/app/queue.py`, `apps/downloader/app/worker.py`; create `packages/db/migrations/0006_hyperframes.sql`, `packages/db/test/hyperframes.test.ts`, `packages/hyperframes/src/catalogue.ts`, `packages/hyperframes/assets/frame-presets/*/FRAME.md`, `packages/hyperframes/test/catalogue.test.ts`; extend `apps/downloader/tests/test_queue.py` and `test_worker.py`.

**Interfaces:** Produce project kind `clipper | hyperframes`; tables `hyperframe_projects`, `hyperframe_revisions`, `hyperframe_generation_runs`, `hyperframe_revision_inputs`, `hyperframe_requests`, `hyperframe_artifact_gc`; media source `hyperframes`; clip origin revision reference. `claim_job(conn, worker_id, supported_types)` claims only registered handlers. Produce `STARTERS: readonly StyleStarter[]` and `getStarter(id: string | null): StyleStarter | null` with immutable guidance/hash/version.

- [x] Write tests: a Hyperframes project accepts null source; a clipper project rejects it; cross-project parents/assets are rejected; generated media requires revision provenance and no expiry; duplicate request/revision identities conflict. Queue tests leave an unsupported render job queued while Python claims generation. Catalogue tests assert all 13 IDs, source attribution, nonempty FRAME guidance, and deterministic hashes.
- [x] Run the targeted DB/queue/catalogue tests; expect failures on missing schema/types and unfiltered claims.
- [x] Add additive migration 0006 and reconcile the real 0004/0005 migration/journal/test-helper state without rewriting applied SQL. Implement RLS, ownership constraints, same-project references, stage-job uniqueness, and cleanup tombstones. Vendor the approved upstream FRAME snapshots and exact catalogue metadata; attach font files through trusted asset preparation.
- [x] Run `bun run test packages/db/test/hyperframes.test.ts packages/hyperframes/test/catalogue.test.ts` and `python -m pytest apps/downloader/tests/test_queue.py apps/downloader/tests/test_worker.py`; expect all pass, including legacy job handling.
- [x] Include this task and its verified checks in the integrated feature commit described above.

### Task 3: Owner-scoped project and revision API

**Files:** Create `apps/web/lib/hyperframes/types.ts`, `errors.ts`, `projects.ts`, `revisions.ts`, `routes.ts`; create routes under `apps/web/app/api/hyperframes/projects/` for creation, project/draft access, revisions, retry, download, and timeline actions; create `apps/web/test/hyperframesProjects.test.ts`, `hyperframesRoutes.test.ts`; modify upload deletion/expiry handling in `apps/web/lib/mediaAssets.ts` and `apps/downloader/app/reaper.py`.

**Interfaces:** Produce `createHyperframeProject(sql, userId, requestKey): Promise<{projectId:string}>`, `getHyperframeProject(sql, userId, projectId): Promise<HyperframeProjectDto>`, `saveHyperframeDraft(sql, userId, projectId, draft, expectedVersion): Promise<HyperframeProjectDto>`, `submitHyperframeRevision(sql, userId, projectId, input): Promise<{revisionId:string;jobId:string}>`. Draft contains prompt, starter ID/version, output settings, asset IDs, and optional base revision. DTO includes revisions, selected/active IDs, draft version, typed status/errors, and original/preview/download availability.

- [x] Write integration tests for ownership denial, identical-key deduplication, changed-payload key conflict, stale draft version, one active pipeline, valid base-source requirements, upload preparation holds, and atomic job creation. Assert retries copy frozen inputs to a new revision and retain failure history.
- [x] Run `bun run test apps/web/test/hyperframesProjects.test.ts apps/web/test/hyperframesRoutes.test.ts`; expect missing-service failures.
- [x] Implement transactional services and thin logged routes using `currentAppUser`. Use explicit typed validation, status codes, request keys, optimistic draft versions, and locks compatible with upload deletion/reaping. Never accept client storage paths. Draft creation alone queues no generation.
- [x] Run those tests plus existing media-asset route tests; expect unchanged upload behavior except correctly held inputs.
- [x] Include this task and its verified checks in the integrated feature commit described above.

### Task 4: Durable prompt generation and bounded repair

**Files:** Create `apps/downloader/app/hyperframes/{contract,prompt,inputs,generation}.py`, `apps/downloader/app/handlers/generate_hyperframes.py`, `apps/downloader/tests/test_hyperframes_generation.py`; modify `app/providers/llm.py`, `app/worker.py`, and existing provider tests.

**Interfaces:** Consume the Task 1 bundle JSON and Task 2 tables/catalogue snapshots. Produce `handle_generate_hyperframes(conn, job) -> None`, `validate_generation_response(text, output) -> dict`, and checkpointed staged-bundle keys. `call_llm` gains optional generation settings while existing analysis behavior remains unchanged. Generation sends Node a render job with revision ID, candidate hash, and immutable bundle reference.

- [x] Write tests for correct provider precedence, style/base-source context, exact output settings, malformed/truncated JSON, one repair only, missing/expired owned assets, durable snapshot reuse, and ambiguous dispatched request handling. Assert a resumed checkpoint does not make a second paid call and a completed snapshot survives original upload deletion.
- [x] Run `python -m pytest apps/downloader/tests/test_hyperframes_generation.py`; expect missing handler/contract failures.
- [x] Implement the structured manifest prompt, bounded parsing, input snapshots and hashes, safe provider errors, dispatch/response checkpoints, and independent heartbeat. Never follow model-provided URLs or commands. Enqueue validation atomically with staged source state; release input holds only after verified copies or terminal failure.
- [x] Run generation, LLM, reaper, and worker tests; expect pass and unchanged analysis defaults.
- [x] Include this task and its verified checks in the integrated feature commit described above.

### Task 5: Fenced validation, rendering, publication, and cleanup

**Files:** Create `apps/hyperframes-worker/package.json`, `src/{queue,coordinator,storage,cleanup,main}.ts`, `test/coordinator.test.ts`; extend Python stage handoff/terminal handling and queue tests; add worker Dockerfile and configuration.

**Interfaces:** Consume `runComposition` service protocol and staged bundle jobs. Produce `processHyperframeJob(sql, job, dependencies): Promise<void>`, `claimRenderJob(sql, workerId): Promise<RenderJob|null>`, and lease-fenced stage updates. Publication creates one ready generated media asset for a sealed revision. Cleanup consumes durable tombstones and temporary object manifests.

- [x] Write tests: validation seals source before MP4; preflight failure enqueues one repair or fails; render failure keeps source ready; render retry makes no model call; stale worker writes publish nothing; duplicate completion yields one asset; upload failure never exposes a ready render; successful/terminal transitions release the active lock.
- [x] Run `bun run test apps/hyperframes-worker/test`; expect failures before implementation.
- [x] Implement type-filtered claims, independent heartbeat, candidate-hash stage identity, compare-and-set lease writes, bounded service calls, storage checksum/probe checks, transactional publication, and 24-hour temporary cleanup. Keep credentials in the coordinator and never in the renderer or bundle. Store tombstones before project-row deletion and retain them on object deletion errors.
- [x] Run coordinator integration tests and a trusted-fixture job through storage/DB; expect one playable published artifact and no duplicate rows after replay.
- [x] Include this task and its verified checks in the integrated feature commit described above.

### Task 6: Generated media in the existing timeline

**Files:** Create `apps/web/lib/hyperframes/timeline.ts`, `apps/web/test/hyperframesTimeline.test.ts`; modify `apps/web/lib/{clips,clipTypes,mediaAssets}.ts`, `packages/engine/src/types.ts`, `packages/engine/src/timeline/{defaults,normalize}.ts`, affected preview/export sizing, and media panel support; extend engine/output tests.

**Interfaces:** Produce `openHyperframeTimeline(sql, userId, projectId, revisionId): Promise<{clipId:string}>`, `appendHyperframeRevision(sql, userId, projectId, clipId, revisionId, requestKey): Promise<ClipEditorPayload>`. Generated editor payload identifies its origin revision and nullable candidate, resolves ready assets directly, and has empty words/no caption content. Normalize the three supported output pairs while preserving legacy portrait fallback.

- [x] Write tests asserting square/landscape dimensions survive save/reload/export setup; silent defaults contain no fabricated audio; repeat Open reuses the clip; trim revision 2 to 12 seconds, create revision 3, and assert revision-2 edit JSON is unchanged. Append revision 3 once per request key and preserve output/previous tracks, with fit geometry for different aspects.
- [x] Run `bun run test apps/web/test/hyperframesTimeline.test.ts packages/engine/test`; expect failures on source/candidate assumptions and fixed portrait output.
- [x] Implement explicit generated-clip read/save/preview paths and source-aware media resolution without weakening ownership. Add a ready-revision media section and newer-revision notice; disable incompatible candidate actions. Preserve the current browser-export capability checks.
- [x] Run generated and existing clips/media/editor/export tests; record feature passes and unchanged baseline failures separately. Probe actual portrait and landscape edited exports.
- [x] Include this task and its verified checks in the integrated feature commit described above.

### Task 7: Approved prompt workspace and style gallery

**Files:** Create `apps/web/components/hyperframes/{DESIGN.md,HyperframeWorkspace.tsx,PromptComposer.tsx,StyleGallery.tsx,StyleSample.tsx,RevisionHistory.tsx,RevisionPreview.tsx,useHyperframeProject.ts,hyperframes.module.css}`; create `apps/web/app/hyperframes/new/page.tsx`; modify home entry and `apps/web/app/projects/[id]/page.tsx`; create `apps/web/test/HyperframeWorkspace.test.tsx` and `HyperframeStyleGallery.test.tsx`.

**Interfaces:** Consume catalogue and project DTO/routes. `HyperframeWorkspace({projectId?:string,initialProject?:HyperframeProjectDto})` owns draft/revision selection; `StyleGallery({value,onApply,onClose})` previews then applies a starter without changing prompt. State hook handles fetch/poll, optimistic version conflicts, request keys, reconnect, and multipart upload completion before submission.

- [x] Write interaction tests for Generate validation/submission states, preserving prompt when applying Cobalt, draft download gating, search/empty results, restore revision/style, failed generation retaining a previous ready preview, and new generation preserving timeline links. Verify Escape/focus return and keyboard selection.
- [x] Run the two component tests; expect missing UI failures.
- [x] Implement the approved layout and four featured plus all-13 gallery. Record visual purposes/dials in DESIGN.md. Use real starter guidance/samples and clear draft labels; native controls, visible labels, 44px targets, pointer/disabled states, focus rings, reduced motion, media aspect ratios, and complete empty/loading/error states. Keep source and edited-export actions distinct. Add only navigation that reaches implemented routes.
- [x] Run component tests and typecheck. Verify the first desktop/narrow layouts before moving to integration; fix actual overflow rather than hiding it.
- [x] Include this task and its verified checks in the integrated feature commit described above.

### Task 8: Scoped preview, range delivery, and development wiring

**Files:** Create preview gateway/adapter modules under `apps/hyperframes-worker/src/preview/` and `apps/web/lib/hyperframes/preview.ts`; update asset download/content routes for range support; create preview/range/security tests; add `docker-compose.hyperframes.yml`, environment examples, and `docs/hyperframes.md`.

**Interfaces:** Produce short-lived revision-scoped preview capabilities, a gateway serving only sealed bundle paths, and a controlled iframe play/seek/status bridge with frame-window/nonce checks. MP4 fallback always works when no preview origin is configured. Generated download uses owner authorization and correct Range/206 headers.

- [x] Write tests for cross-owner/project access, expired/wrong-revision capabilities, traversal, CORS without credentials, forged iframe messages, and byte-range playback/416 behavior.
- [x] Run the preview and range tests; expect missing boundary/delivery failures.
- [x] Implement the separate-origin source preview with explicit bundled runtime and restricted CSP/sandbox. Use no app-origin executable HTML. Wire filtered workers, isolated render network, readonly/non-root renderer, bounded tmpfs/resources, runtime health/configuration checks, and offline font preparation. Keep all source/render artifacts outside existing short-lived prefixes.
- [x] Run boundary tests, local service health checks, and container checks when the runtime is available; record what actually ran. Update local run/troubleshooting instructions with original versus edited export behavior.
- [x] Include this task and its verified checks in the integrated feature commit described above.

### Task 9: End-to-end evidence and final review

**Files:** Add `docs/superpowers/verification/2026-12-12-hyperframes-projects.md`; update plan checkboxes/ledger and fix only demonstrated failures in their owning modules.

**Interfaces:** Consume the complete approved workflow. Produce a measured verification artifact, element-by-element UI evidence, an antislop Delivery Gate report, and a separate final author review when no reviewer tool is available.

- [x] Run the full relevant TypeScript/Python suites, typecheck, and Next production build. Use only the isolated test DB. Record baseline/environment failures separately from regressions.
- [ ] Run a real prompt through a configured provider, revise its style and verify model output through final MP4 publication. Pending: no provider key is configured for the verification environment.
- [ ] Run a fresh URL-clipping smoke flow with configured external services. Existing clipping/editor suites were run; no fresh live flow is claimed.
- [ ] Complete a cold coordinator Docker dependency install. Registry downloads stalled; the compiled coordinator passed actual Linux container checks separately.
- [x] Render trusted fixtures in each aspect ratio, including 30 seconds; verify source restore, render retry without model calls, retained snapshots, refresh/reconnect, independent timelines and actual edited MP4 exports. Record measured durations and fixture identity in the verification report.
- [x] Browser-check all newly built controls at desktop and narrow widths, keyboard navigation, focus return, empty/loading/error states, draft labels, revision preservation, actual media seeking, and console logs. Record each action/result and contrast measurements. Inspect frames for actual movement and text fit.
- [x] Read the requesting-code-review prompt and perform a separate whole-branch self-review against spec/plan, with ownership, leases, generation billing ambiguity, and asset retention explicitly checked. Reproduce important findings in tests before fixing them. Record remaining limitations honestly; no fake pass for unavailable container/provider checks.
- [x] Complete the antislop Delivery Gate with one evidence-backed line per item in the verification artifact, and link it in the handoff. Do not call the feature fully verified while a required check is pending.
- [x] Commit verified changes locally, preserve the attached worktree, and report implementation, checks, and material limits. No push/deploy/merge is part of this task.

## Plan Self-Review

Reviewed against every section of the approved design: contracts/runtime (1), schema/catalogue/routing (2), drafts/revisions/ownership (3), provider and snapshots (4), fencing/publication/cleanup (5), independent timelines/formats (6), approved UI and antislop (7), preview/delivery/wiring (8), and real acceptance evidence (9). The Review Focus conditions each have an owning test task. Shared names and types are defined before consumption. The runtime check deliberately comes first so an incompatible sandbox or dependency is discovered before broad integration.

Execution authorization: the user approved the complete design and said to continue, then selected antislop during mode. Proceed in this session under the developer instruction to complete authorized work without repeated permission requests. No subagent tool is available. Environment setup and runtime verification are part of execution; any unavailable prerequisite must be reported without claiming success.
