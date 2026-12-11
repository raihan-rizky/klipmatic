# Hyperframes projects, style starters, and timeline editing

Date: 2026-12-12

Status: Design for approval. The combined workflow and style-picker mockup have been accepted; this document has not yet been approved for implementation.

## Intent

Let a Klipmatic user describe a short motion-graphics video, generate it with Hyperframes, revise it through prompts, and download an MP4. The same rendered video can enter Klipmatic's existing timeline for trimming, overlays, audio, and further export.

The user asked for prompt-to-video Hyperframes projects, chose motion graphics as the initial focus, requested both a dedicated project workspace and the existing timeline, and asked for Hyperframes style starters. They accepted the interactive style-picker mockup. They have not requested deployment or publication.

“Instant” means the application accepts the request and shows useful progress immediately. Generation and encoding run asynchronously. Do not promise a completion time the system has not measured.

## Approaches

| Approach | Benefit | Tradeoff |
| --- | --- | --- |
| Dedicated Hyperframes workspace only | Clear prompt, source revision, preview, and download workflow | Leaves existing timeline tools disconnected |
| Generate directly into the existing timeline | Reuses familiar editing tools | Makes source revisions and prompt editing harder to distinguish from edits to rendered media |
| Dedicated workspace with an explicit timeline handoff | Keeps prompt revisions coherent while supporting existing editing tools | Requires project-type dispatch and generated-media support throughout the editor |

The user selected the combined approach by asking “why not both?” A Hyperframes revision and a timeline edit are distinct saved objects with an explicit connection.

## Scope and assistant-selected defaults

Accepted scope:

- Dedicated Hyperframes projects that do not require a source-video URL.
- Prompt generation and follow-up prompts, playable previews, MP4 downloads, saved revisions, and timeline editing.
- Optional Hyperframes style starters with a full gallery.
- Existing URL-based clipping remains available.

The following are implementation proposals made by the assistant, not independently selected user requirements:

| Decision | Proposed first release | Reason |
| --- | --- | --- |
| Duration | 15 seconds by default; 10, 15, or 30 seconds | Keeps generation and rendering bounded |
| Output | 9:16 at 1080×1920 by default; 16:9 at 1920×1080 and 1:1 at 1080×1080; 30fps | Supports common short-video formats without arbitrary encoding settings |
| Content | Animated text, shapes, composition, and optional uploaded logos/images | Matches the selected motion-graphics focus |
| Audio | No generated narration or music; users can add audio in the timeline | Reuses existing editing capabilities without a new audio-generation service |
| Style | Auto from prompt by default; 13 optional bundled starters | Keeps a style choice optional |
| Access | Existing signed-in and browser-scoped guest identities | Preserves Klipmatic's current access model |
| Retention | Saved revision sources, required inputs, and renders persist until their owning project is deleted | Makes saved revisions useful after temporary upload expiry |
| Submission | One active revision generation/render pipeline per project | Avoids conflicting draft state and unnecessary duplicate work |

First-release non-goals: a new layer/keyframe editor, editing individual Hyperframes elements inside the video timeline, arbitrary user-supplied executable projects, an asset marketplace, external stock-media search, generative imagery, billing plans, collaboration, automatic deployment, and a server-export replacement for the existing timeline exporter.

Failures to avoid: fabricated success without an actual MP4; losing a revision's appearance after a starter update; a new prompt overwriting timeline edits; landscape output silently becoming portrait; exposing generated executable content on the application origin; and making generated projects depend on fake source videos or transcripts.

## Product workflow

### Create and generate

The home entry offers the existing video-URL flow and a Hyperframes flow. The latter contains a prompt, optional images/logo, style selection, duration, aspect ratio, and Generate action. Use existing Indonesian product copy and Klipmatic's dark, cream, and lime visual language.

The browser can collect attachments before submission. Generate creates a draft Hyperframes project if necessary, finishes its uploads, and submits the first revision. Draft creation and revision submission have separate idempotency keys so reconnects cannot create duplicate projects. Failed uploads preserve the prompt, selections, and draft project for retry.

The dedicated project workspace shows the prompt and revision history alongside a preview. Its progress stages describe real work: preparing assets, generating the animation, checking the composition, and rendering the MP4. Rendering reports frame progress where the runtime supplies it; generation does not invent a percentage or countdown.

Once validated source is ready, an isolated interactive preview may become available while MP4 rendering continues. If a separate preview origin is not configured, show a poster and progress until the MP4 is ready. The finished MP4 is always playable and downloadable without browser encoding support.

### Revise and restore

A follow-up prompt creates a new revision based on an explicitly identified earlier revision. It carries forward that revision's source and selections unless the user changes them. Duration and format controls take precedence over contradictory prompt text; an explicitly selected style supplies defaults that the user's prompt can refine.

The user can keep viewing earlier ready revisions while a new one runs. Restoring a revision selects it and restores its prompt context, style, dimensions, duration, and asset references into the draft. It neither deletes newer history nor rewrites a saved revision. Generating from a restored revision creates a new revision with that revision as its parent.

Changing a style or other draft input shows a clearly labeled draft preview. Download and timeline import must refer to a specific rendered revision, never to an unrendered draft. The draft cannot present an earlier MP4 as if it already reflects the new selection.

### Edit in timeline

Edit in timeline creates or opens the editor clip associated with the selected rendered revision. It imports that revision's MP4 as normal video media. The initial clip spans the video duration, uses the selected dimensions, and has no invented audio or transcript/caption content.

The timeline saves its own edits independently. New Hyperframes generations leave existing clips, trim points, audio, overlays, and output dimensions untouched. An editor can show that a newer rendered revision exists. The user may open that revision's own timeline or explicitly add its video to the current timeline through the media panel. Adding appends at the end of the primary video track; normal editor controls can move it afterward. The action is idempotent for the same request key, while deliberate subsequent additions remain possible.

When a newly added render has a different aspect ratio, preserve the timeline's output dimensions and fit the added video within them. Do not change the existing project's crop or output as a side effect. All import targets and assets must belong to the same user and project in this first release.

The UI explains that text and motion inside the generated video are changed through the Hyperframes prompt; the timeline edits rendered media. Label the original render download separately from the edited timeline export.

## Hyperframes style starters

Ship the 13 FRAME specifications used in the approved mockup:

Editorial Forest, BlockFrame, Blue Professional, Bold Poster, Cobalt Grid, Code Editorial, Daisy Days, Capsule, Broadside, Biennale Yellow, Cartesian, Coral, and Creative Mode.

These are palette, typography, and composition starters. The upstream FRAME specifications do not define motion presets; motion is generated for the prompt. Do not market them as official animation templates.

Use four featured cards plus a searchable gallery with Editorial, Bold, Minimal, and Playful filters. Each gallery item includes a visual sample, name, short description, palette, font details, and source link. Preview a selection before applying it. Applying preserves the prompt. Auto from prompt remains an explicit choice with no forced preset.

The categories and featured-card ordering are Klipmatic presentation choices. Store the full upstream FRAME guidance, not just the three display swatches used in a thumbnail. Vendor a reviewed snapshot with its upstream reference, content hash, version, and applicable attribution. Resolve required font files during trusted build/preparation and bundle them for preview and rendering; do not depend on live Google Fonts requests in a render job.

A revision records its starter ID or Auto, the starter version/hash, resolved style settings, and the guidance actually used. Updating the catalogue cannot alter previous revisions. Follow-up prompts use the base revision's snapshot unless the user explicitly applies another starter. An Auto revision stores its resolved palette and typography so follow-up edits can preserve its appearance.

On small screens, stack the gallery and selected-style detail without horizontal page overflow. Support keyboard selection, focus management, Escape to close, accessible selected states, and an empty search state. The draft sample must be visibly distinct from an actual generated result.

The throwaway reference lives under `.superpowers/brainstorm/1583-1797007306/content/`: `hyperframes-style-starters.html`, `hyperframes-style-gallery.css`, `hyperframes-style-workspace.js`, and `hyperframes-style-data.json`. These are design artifacts, not production code. Do not commit the companion's session state or access key.

## Existing code and required integration

The application uses Next.js/React, a shared TypeScript editing engine, PostgreSQL/Drizzle, a Python job worker, and R2/MinIO storage. Build on those systems.

| Existing boundary | Required change |
| --- | --- |
| `apps/web/lib/createProject.ts` and project routes | Retain URL creation; add source-free Hyperframes creation and typed project loading |
| `projects.source_id` is required today | Add a project kind and a constraint tying source presence to kind |
| Project pages and lists assume a source/candidate workflow | Dispatch by project kind and include source-free projects in owned-project queries |
| `clips.candidate_id` is nullable in SQL, but clip reads/updates join candidates | Add a deliberate generated-clip path throughout loading, saving, preview, and media resolution |
| `ClipEditorPayload.clip.candidateId` is a required string | Represent generated clips explicitly; do not fabricate a candidate |
| `media_assets.source` and asset queries assume candidate/upload | Add generated-media provenance and broaden only the relevant owner-scoped paths |
| Engine output and normalization force 1080×1920 | Preserve the three supported dimension pairs through normalization, preview, editing, and export |
| Python job claims take any queued type | Filter claims by supported types before adding a Node renderer worker |
| `llm_runs.source_id` is required | Track Hyperframes generation runs separately instead of creating a fake source |
| Upload cleanup expires media after three days | Snapshot revision inputs durably and teach cleanup about temporary preparation holds |
| Asset content proxy does not forward byte ranges | Support seeking/range requests for generated MP4 playback and download |

Existing video projects keep their present defaults and behavior. A source-free project must not enqueue ingestion, transcription, source-segment fetching, or candidate-preview work merely to satisfy a shared editor component.

## Data and revision contracts

Names below are proposed; final migration naming is left to the builder. Preserve these invariants:

- `projects.kind` distinguishes `clipper` and `hyperframes`. Backfill existing rows to `clipper`. Clipper projects require `source_id`; Hyperframes projects require it to be null.
- A Hyperframes project state stores its draft, selected revision, and active revision reference. Draft updates use an optimistic version check so a second browser tab cannot silently overwrite newer draft state. Selected/parent revision references must belong to that project.
- `hyperframe_revisions` stores project ID, project-local revision number, parent ID, optional retry-of revision ID, request/idempotency key, immutable prompt and input settings, style snapshot, durable input manifest, source manifest/hash, output metadata, progress/error state, and timestamps. Revision numbers and request keys are unique within a project. Parent source must be ready and belong to the same project; a failed request may be referenced as retry-of without pretending it has usable source.
- `hyperframe_generation_runs` records provider/model, prompt-contract version, input hash, initial/repair attempt, request status, response checkpoint, and usage/cost when provided. Never store an API secret in a revision, bundle, or log.
- Revision input links hold uploaded assets while they are copied into the durable revision namespace. Hold acquisition and upload deletion/expiry checks use compatible locking. A referenced upload cannot disappear during preparation. Once the immutable snapshot is verified, release the temporary hold.
- Each ready rendered revision has one `media_assets` row with `source = 'hyperframes'`, a unique revision reference, owning user/project, storage key, checksum, width, height, duration, and actual audio flag. Its expiry and candidate-clip reference are null. Enforce provenance and same-project ownership in constraints and application checks.
- A generated editor clip has null `candidate_id`, a reference to its originating revision, and an independent edit specification. A uniqueness constraint makes repeated Edit in timeline actions open the same revision's editor clip. Adding other revisions as timeline assets does not change that origin reference.
- Request deduplication for project creation, revision submission, and timeline addition is durable. The same key with a different payload returns a conflict rather than silently accepting the earlier request.

Revision inputs become immutable when accepted. Source files become immutable when validation publishes the source. Render publication attaches an immutable artifact to that source hash. Progress, attempts, and error metadata may change; previously published source or render bytes may not. A repair before source publication stays within the revision's bounded generation attempts. A requested source change after publication creates a new child revision.

Use distinct source and render statuses rather than one ambiguous success flag: source `queued/generating/validating/ready/failed`; render `not_started/queued/rendering/ready/failed`. A source-ready revision with a failed render can retain a valid interactive preview and offer a render-only retry.

## Generation and rendering architecture

### Trusted generation

Add a Hyperframes generation handler to the existing Python worker. It reuses the current credential-selection behavior: configured LLM environment credentials, legacy fallback, then encrypted user BYOK. Add generation-specific token limits without changing analysis defaults. Missing/invalid credentials produce an actionable setup error through the existing settings flow.

Generation accepts the prompt, fixed output settings, selected FRAME guidance or Auto direction, input asset metadata, and the base revision's source when revising. Images are available to the composition; do not imply image-understanding support for providers that currently accept only text. The user can identify a logo's intended use in the prompt.

The model returns a versioned structured file manifest, not shell commands or a package installation recipe. A bundle contains `index.html`, separate scene compositions, styles/animation code where needed, and references to owned asset files. Pin runtime dependencies outside model control. The composition follows the real Hyperframes format, including scene templates, matching composition/timeline IDs, paused GSAP timelines, and deterministic seeking.

Reject absolute/traversal paths, duplicate paths, symlinks, unsupported files, missing assets, remote dependencies, oversized bundles, invalid timing/dimensions, and attempts to add packages or execute server-side code. User prompts and asset metadata remain data in the generation contract. Static checks help reject malformed output but are not the execution security boundary.

Proposed operational caps: prompt 4,000 characters; up to five PNG/JPEG/WebP inputs of 10 MiB each, decoded dimension limits enforced; at most eight scenes; generated text bundle at most 256 KiB excluding trusted dependencies/assets. Make provider token budgets and render deadlines configurable. Truncation is an error, never a partially successful video.

Use Hyperframes validation plus an isolated seek/snapshot smoke run across scene boundaries, middle frames, and the final visible frame. Check required assets/fonts, playback duration, deterministic reseeking, and console errors before publishing source. Permit one automatic repair from concise validation diagnostics: one initial model generation and at most one repair per revision. Repairs cannot change the user's fixed output settings. After the limit, retain the failure. An explicit generation retry creates a new revision copying the frozen inputs and recording retry-of, with its own bounded attempt budget; it does not erase the failed request.

### Render worker and isolated runtime

Add a Node-based render coordinator because Hyperframes uses a browser/FFmpeg runtime. The Python worker claims existing job types plus `hyperframes_generate`; the Node coordinator claims only `hyperframes_render`. Both use the existing PostgreSQL queue and lease semantics.

The worker handoff is explicit:

1. Python snapshots inputs, calls the provider, checkpoints its response, performs structural validation, and stages an unpublished candidate bundle. It sets source status to validating and enqueues a render job keyed by revision and candidate hash in the same transaction.
2. The Node coordinator runs lint and the isolated seek/snapshot preflight on that candidate. A composition error returns bounded diagnostics to a repair generation job if the revision has a repair attempt left. Otherwise source fails. Infrastructure retries reuse the candidate and do not call the provider.
3. On preflight success, Node seals and publishes that source hash and its poster, making the isolated preview eligible for access. It continues to full MP4 rendering from exactly that bundle. A later encoding failure leaves the source ready and the render failed, with a render-only retry available.

The trusted coordinator holds database/storage credentials and transfers the candidate or sealed bundle to a separate, credential-free renderer service. The renderer runs the pinned Hyperframes CLI/runtime in a fresh per-job directory and browser profile. Generated JavaScript executes only inside Chromium, never through Node evaluation, a shell, or a model-provided build script.

The renderer container runs as a non-root user, retains the Chromium sandbox, has a read-only base filesystem with bounded temporary storage, resource/time limits, and no external network egress. A dedicated internal network connects it only to the coordinator; the coordinator exposes no application/database service on that network. The page can request only its own bundle resources from a loopback static server. Block API endpoints, arbitrary file paths, network connections, downloads, and cross-job resources. Browser interception and CSP supplement the OS/container boundary.

Only the current job's inputs and outputs are staged in the renderer. Use fresh profiles, remove temporary files after completion, and take a runner out of service if cleanup fails. Concurrency uses separate isolated runners. Do not mount cloud credentials, application directories, database sockets, or a Docker socket into a renderer. No `--no-sandbox` production fallback. A container/launcher choice is left to the builder provided these boundaries are demonstrated in the runtime verification.

Use a fixed output contract: H.264 MP4, yuv420p, 30fps, selected dimensions, fast-start metadata, and silent output for the initial motion-only workflow. Probe the actual result and reject empty/truncated files, wrong dimensions, wrong duration beyond one frame, or unexpected audio. Publish the MP4 only after successful validation and storage upload. The earlier poster is tied to the same validated source hash. The render coordinator inserts the generated media row and marks completion atomically after verifying the final object.

Pin a compatible tested Hyperframes CLI/runtime/player set and lock its dependencies. Runtime artifacts and required fonts must be available offline in the render image/bundle. Record runtime, source, style, and asset hashes for reproducibility. Do not assume an API or CLI flag from an unpinned latest release.

### Preview boundary

Serve source previews only on a dedicated origin with no application cookies or credentials. Issue short-lived, revision-scoped capabilities after an ownership check; every bundle file request is constrained to that revision and validated path. Do not expose storage credentials or bucket listings. Local development uses a separate hostname/origin as well.

Embed with a sandbox allowing scripts but not same-origin privileges, forms, popups, or top navigation. Bundle the runtime explicitly; do not depend on parent-frame script injection. CSP permits the scene-template fetches and font/media requests required within that capability's bundle, while blocking other connections. Serve those scoped resources with the CORS behavior required by an opaque-origin iframe, without credentialed requests or general bucket access. The parent accepts a small play/seek/status message protocol, checking the actual iframe window and a per-instance nonce; an opaque-origin message cannot be trusted by origin string alone. It never accepts arbitrary HTML or executable instructions from the frame.

The official Hyperframes player can be used if its pinned version meets this contract; otherwise use a thin controlled iframe adapter. If a safe source-preview origin is unavailable, the MP4 preview path remains functional. Source content must never be served as executable HTML through the main app's authenticated asset endpoint.

## Queue, retries, and recovery

Draft creation commits only the project and its draft state. Revision submission atomically commits frozen request inputs, temporary input holds, the active-pipeline lock, the revision, and its generation job. Freeze and verify durable input snapshots before making a paid model request. Store model responses and validated source checkpoints so rendering failures do not re-run generation. Stage-job uniqueness includes revision, stage, and candidate/attempt identity, so a repair is distinct from a duplicate delivery.

Heartbeat long provider/render calls well within the existing 300-second stale-lock threshold, using an independent connection when necessary. All new-stage heartbeat, completion, failure, and publication writes are fenced by job ID, worker identity, and claim attempt/lease token. A stale worker cannot publish after a replacement claim.

Use deterministic artifact namespaces and checksums. A retry can reuse a completed stage or upload, and repeated completion cannot create another media asset or timeline clip. Temporary results have a separate prefix and are cleaned after 24 hours; saved revision artifacts do not inherit temporary lifecycle rules.

Retry bounded transient infrastructure failures with existing queue backoff. Retry rendering from sealed source without another model call. Invalid credentials, missing inputs, policy-rejected/invalid output after repair, and unsupported configuration are terminal until the user changes something.

Exactly-once external provider billing cannot be guaranteed when a response is lost. Persist a dispatch record, use provider idempotency where supported, and do not silently issue another paid request after an ambiguous dispatched attempt without a recoverable response. Show an explicit generation-retry action in that case. Record the new attempt rather than presenting it as the original completed call.

Refresh and reconnect load durable revision/job state. A failed new revision does not remove the last playable one. Terminal revision failure or render completion releases the project's active-pipeline lock; an internal repair handoff keeps it. Historical errors remain visible. Render-only retry reacquires the lock and preserves source. Explicit generation retry creates a new revision with copied inputs and a retry-of link. Source changes after successful publication use an ordinary new child revision.

## API, storage, and ownership

Use a dedicated Hyperframes API namespace for draft creation, project/draft reads and updates, revision submission/history, revision status, scoped preview access, render retry, download, and timeline import. Existing `/api/projects` URL creation stays backward compatible. Exact endpoint names are builder discretion; all return typed errors and owner-scoped resources.

Authenticate through `currentAppUser` and create local profiles through the existing path. Check ownership for every project, revision, parent, input asset, target clip, artifact, and preview capability. Never trust a client-supplied storage key. Add corresponding RLS policies to new tables; use service-worker privileges only server-side. Apply the application's existing request protections to mutations.

Store persistent artifacts under an owner/project/revision namespace outside `audio/`, `segments/`, and `previews/` TTL prefixes. Source includes all scene files, a manifest, pinned runtime references, the exact style guidance, durable image copies, and required font files. Incomplete uploads retain their existing cleanup behavior unless a bounded preparation hold is active. Failed preparation releases holds and schedules temporary artifacts for cleanup.

When an authorized project deletion occurs, invalidate access and enqueue durable cleanup for its generated artifacts and input snapshots. Keep a cleanup tombstone until object deletion succeeds; do not depend on querying rows after cascading them away. Delete generated asset rows consistently with their owning project rather than applying the current upload-oriented `project_id SET NULL` behavior to them. Referenced revision assets cannot be deleted independently through the upload-delete route. No new deletion UI is required solely for this feature.

MP4 delivery must support Range/206 responses, correct Content-Type/Length/Range headers, cache separation, and download filenames. Use an owner-authorized short-lived object URL or a range-aware server proxy. A source-preview capability does not grant access to another revision or to MP4 download routes. Logs contain IDs, stage timings, hashes, and safe error codes, not API secrets or full private prompts/source.

## Compatibility and rollout

Introduce the project type and tables additively. Update Drizzle schema, SQL migrations, RLS, and development migration wiring consistently. The repository currently has raw migrations 0004/0005 beyond the journal's 0003; reconcile that real state before assigning a new migration number. Do not reset the database or rewrite applied migrations.

Deploy compatible type-filtered worker claims before enabling new jobs. Add health/configuration checks for renderer availability and required runtime versions. Feature enablement must not create jobs an older worker will consume. The implementation work includes local development wiring and documentation; it does not authorize deployment, publishing, or pushing.

Generalize engine output dimensions without changing valid legacy project defaults. Audit preview sizing, crop math, overlays, captions, export frame sizes, and normalizers, rather than changing a TypeScript type alone. Generated clips use their ready media asset directly and bypass candidate/source loading.

Original Hyperframes MP4 download works without WebCodecs. Edited timeline export keeps the browser encoder requirements already present; explain unsupported-browser export failures through the existing flow.

## Acceptance and verification

The feature is complete only when the following run against the real application and runtime, not just mock data:

1. Create a Hyperframes project from a prompt without a source URL; observe real job stages, play its generated result, and download a probed nonempty MP4.
2. Generate a representative motion-graphics prompt in each supported aspect ratio. Confirm dimensions, 30fps, expected duration, multiple visibly different animation frames, and repeatable seeking. Verify a representative 30-second render within the configured resource/time budget.
3. Use all 13 starter definitions in catalogue/asset validation, and render representative contrasting starters plus Auto. Verify fonts, palettes, searchable categories, empty states, prompt preservation, and per-revision restoration. Starter examples alone do not establish render correctness.
4. Generate revision 2, import it into the timeline, trim it to 12 seconds, add an overlay/audio edit, then generate revision 3 with another style. The revision-2 edit remains unchanged after refresh. Explicitly adding revision 3 works without replacing earlier edits.
5. Reopen and export portrait, landscape, and square generated timelines. Validate the exported file's dimensions and content. Verify that existing URL-based project creation, candidate editing, and legacy normalization still work.
6. Repeat submissions and imports with identical keys; simulate worker interruption, stale lease completion, object-upload failure, and render retry. No duplicate revision/media/clip is published, and render retry makes no extra model request. Ambiguous provider completion follows the explicit-retry rule.
7. Exercise missing credentials, invalid/truncated model output, failed repair, missing images/fonts, render timeout, expired preview access, and unsupported browser encoding. Retain useful prior revisions and actionable errors.
8. Confirm source previews cannot read application cookies/storage, navigate the top frame, fetch other assets, or contact arbitrary network endpoints. Confirm the renderer has no app/cloud credentials and cannot access network/host resources. Validate traversal and cross-owner/project denials at API and bundle-serving boundaries.
9. Age original uploads past their normal TTL and confirm a saved revision still previews, rerenders, downloads, and opens in the timeline from its durable snapshots. Confirm temporary artifacts and released holds are cleaned.
10. Check actual desktop and narrow mobile layouts, keyboard/focus behavior, media seeking, and clean relevant browser/server logs. Record provider/model and runtime versions, latency, and any limitations in the implementation handoff.

Use focused unit/integration tests for ownership, schema/output normalization, state transitions, idempotency, queue fencing, and import preservation. Use real renderer smoke tests and browser checks for behavior unit tests cannot establish. Do not add tests solely to mirror markup.

Mockup evidence already obtained: gallery search and empty state, Cobalt/BlockFrame selection, prompt preservation, draft download gating, saved-style restoration, and preservation of a trimmed revision-2 timeline after revision 3. Desktop layout bounds and browser console were checked. The current gallery still needs a real narrow-screen check during implementation. These checks verify interaction intent, not video generation.

## Builder discretion and review

The builder may choose module/file boundaries, exact route/table names, catalogue metadata representation, renderer launcher details satisfying the isolation contract, compatible pinned versions, and test organization. They may adjust operational limits based on measured local runtime behavior, documenting material changes. The accepted combined workflow, immutable published revisions, explicit timeline imports, complete starter set, and ownership/isolation boundaries are not discretionary.

The implementation plan should first demonstrate the pinned Hyperframes runtime, offline font/assets, and sandboxed render/preview boundary with a small real composition. That resolves runtime compatibility before wiring the full generation flow. Product implementation begins only after approval of this document.

Builder check completed on 2026-12-12 using the brainstorming skill's builder-check prompt. No subagent tool was available, so the primary agent performed the permitted self-review. The review resolved the generation-to-validation handoff, retry budget and revision identity, draft/submission transaction boundary, opaque-origin bundle loading, and generated-asset deletion semantics. No important unanswered product question remains beyond approval of the design and its explicitly proposed defaults. Runtime compatibility and performance remain verification work, not claims established by the mockup.

## References

- Existing integration files listed above, plus `packages/db/src/schema.ts`, `apps/downloader/app/queue.py`, `apps/downloader/app/providers/llm.py`, `apps/web/lib/clips.ts`, `apps/web/lib/clipTypes.ts`, `apps/web/lib/mediaAssets.ts`, `packages/engine/src/types.ts`, and `packages/engine/src/timeline/normalize.ts`.
- [Hyperframes repository](https://github.com/heygen-com/hyperframes).
- [Upstream FRAME starter specifications](https://github.com/heygen-com/hyperframes/tree/main/skills/hyperframes/assets/frame-presets).
- Local Hyperframes composition-format and preview/render references inspected during discovery; verify exact pinned release behavior in the implementation plan.
