# Hyperframes implementation verification

Date: 2026-12-12, Asia/Jakarta. Branch: `codex/hyperframes-projects`.

This is the initial feature verification record. Subsequent integration with the newer `main`, corrected baseline tests and production migration checks are recorded in [main integration verification](2026-12-12-hyperframes-main-integration.md). Build results and cleanup statements below describe the initial feature checkpoint.

The approved workspace, 13 optional starters, revision workflow, isolated source preview, original MP4 delivery and independent timeline editing are implemented. This report distinguishes actual rendering from model generation. Every successful video below used a labeled, trusted composition fixture. A live provider-to-video run remains pending because the available local configuration has no LLM/NEBIUS key and the test owner has no BYOK key. The real UI correctly reports that prerequisite. No deployment, push or merge had been performed at this initial checkpoint.

The cold coordinator Docker build was stopped after registry downloads repeatedly stalled, including very small packages. Its Dockerfile now installs only production dependencies for the worker/render workspaces. The same compiled coordinator and pinned vendor/font files were built into a disposable Node 24 image and exercised on the authorized `pos-vps`. This verifies the Linux runtime; it is not a claim that the cold dependency-install build completed.

## Runtime evidence

All remote services used task-owned containers, networks, directories and databases. The renderer was non-root, read-only, without capabilities or provider/storage/database credentials, on an internal network with bounded CPU, memory, processes and tmpfs. Chromium retained its namespace/seccomp sandbox. Sandbox and denied-egress checks passed. No unsafe Chrome sandbox fallback was used.

Runtime identity includes Hyperframes/player 0.10.35, GSAP 3.14.2 and the checksums of 38 licensed offline font faces. The renderer observed Inter through computed styles. Source and media checksums are recorded before publication.

| Actual render | Output | Elapsed | Bytes |
| --- | --- | ---: | ---: |
| Initial portrait fixture | 1080×1920, 10 s | 82,020 ms | 325,263 |
| Landscape acceptance | 1920×1080, 10 s | 108,338 ms | 322,813 |
| Square acceptance | 1080×1080, 15 s | 84,755 ms | 275,036 |
| Long portrait acceptance | 1080×1920, 30 s | 208,392 ms | 448,247 |
| Final runtime after deadline fix | 1080×1080, 10 s | 99,999 ms | 234,235 |

All five outputs probe as H.264, yuv420p, 30 fps, with no audio and the requested duration. Deterministic reseeks passed. An external-fetch composition was rejected with HTTP 422. The strengthened deadline test requires the deadline error and checks that no composition directories or browser children survive; it passed in a disposable Linux container.

Coordinator publication through the actual database and object store completed for portrait and landscape fixtures in 88,822 ms and 100,448 ms. Published video immutability was also enforced by the database when an attempted test-state change was rejected. A separate source-ready fixture completed its production-UI retry through the final Linux coordinator in 79,813 ms: one ready media asset, unchanged source hash, zero model runs, 1920×1080/30 fps/10 s H.264 output.

The final production Next build completed after the clock-tolerance and focused-control/seek-target CSS changes, including route generation and type validation. The web, engine, shared Hyperframes package, renderer and coordinator typechecks passed. The Compose overlay parsed successfully with isolated test configuration. The production app was started on `127.0.0.1:3107` for the browser checks. The migration shell script has zero CR bytes, with LF enforced by `.gitattributes`.

## Original video and timeline evidence

- Original GET and HEAD requests with `Range: bytes=0-1023` returned 206 with matching Content-Range/Length; GET contained 1,024 bytes and HEAD no body.
- Clicking original download saved 325,263 bytes. SHA-256 matched storage metadata: `f424bad06a448f45ee387d77c660a6b51a730f92236a57621cf405d404ae67f4`.
- The portrait timeline was trimmed to eight seconds, with a Pop sound and Red arrow overlay at five seconds. Publishing a newer revision left the saved edit JSON byte-for-byte unchanged.
- Explicit append preserved those tracks and the portrait output, added the ten-second landscape revision at eight seconds, and used contain geometry. The result is eighteen seconds. Opening the newer revision separately created/reused its own landscape timeline.
- Actual edited portrait export: 3,672,423 bytes, 1080×1920, H.264/yuv420p, 30 fps, 18.005333 s, stereo AAC at 48 kHz. The slight container-duration extension is audio padding; video contains the intended eighteen-second timeline.
- Actual independent landscape export: 2,421,093 bytes, 1920×1080, H.264/yuv420p, 30 fps, 10 s, no audio.
- Exported frames at six and twelve seconds were inspected: the red arrow appears over the original portrait composition, and the appended landscape frame is centered with letterboxing. Text remains readable.

## Tests and limits

| Run | Measured result |
| --- | --- |
| Final focused feature suite | 15 files, 57 tests passed |
| Service, RLS, exporter and SVG recheck | 4 files, 31 tests passed |
| Final cache regression recheck | 2 tests passed |
| Clock-skew and HTTP preview boundary recheck | 2 files, 7 tests passed |
| Full TypeScript run before the final small fixes | 450 passed, 24 failed, 9 skipped |
| Full Python run | 315 passed, 2 failed |
| Updated retained-object lifecycle check | 7 tests passed |

The full TypeScript run is not green. Two new project-service tests exceeded the default five-second limit under concurrent database/build load; the focused recheck passed both. The nine skipped RLS tests came from a setup timeout and all passed on recheck. The SVG namespace expectation was corrected and all four catalogue tests passed. The remaining 21 failures are in unchanged authentication-cookie mocks, logging-format expectations, the legacy clip-segment object expectation and project-route mocks. These are not reported as feature passes.

The Python lifecycle failure was caused by the new retained `hyperframes/` namespace; its retention decision is now explicit and all seven lifecycle checks pass. The other failure is the existing development-compose test expecting a configurable worker database URL where the base checkout already hardcodes its local PostgreSQL URL. No fresh live URL-clipping/provider run is claimed. Existing create-project, candidate, editor and engine behavior was covered by the recorded suites.

The provider/checkpoint tests cover strict output parsing, one repair, saved-response reuse, ambiguous dispatch, image snapshots and lease fencing. Real browser generation reached the missing-key failure. Upload and image probing succeeded; the revision retained a SHA-256-verified snapshot with its preparation hold released. Explicit generation retry created a new revision reusing that snapshot. This does not establish real-model output quality.

## Recorded interface actions

| Element or state | Observed behavior |
| --- | --- |
| Home Hyperframes entry | Navigated to `/hyperframes/new`; URL clipping entry remains present |
| Prompt | Edits persisted; gallery Apply preserved the prompt |
| Empty prompt / API-key link | Submit showed the required-prompt message; the error link opened `/settings/keys` |
| Format selector | Portrait, landscape and square selected; no narrow-layout overflow |
| Duration selector | 10, 15 and 30 seconds changed the preview caption |
| Featured starters | BlockFrame, Editorial Forest, Cobalt Grid and Daisy Days each became selected |
| Auto from prompt | Cleared the fixed starter and restored its sample/description |
| Open gallery | Opened the modal with all thirteen actual starter entries |
| All thirteen cards | Each click changed the selected card and detail; names are recorded in `ui-evidence.json` |
| Search | Cobalt returned one result; an unmatched query showed the empty state |
| Clear search | Restored the full gallery |
| Category buttons | Editorial 3, Bold 5, Minimal 3, Playful 2, All 13 |
| Apply | Applied Cobalt, closed the modal, preserved prompt and showed draft status |
| Close / Escape | Closed the gallery; Escape returned focus to its opener |
| Keyboard | Tab reached search with a solid visible outline; native buttons/selects remained keyboard operable |
| Mobile card selection | Scrolled the chosen detail into view inside the modal |
| FRAME source link | Opened the selected Cobalt guidance on the upstream GitHub page |
| Local attachment / Remove | Chose `fixture.png`, removed it and added it again |
| Upload / Generate | Uploaded and probed the image, saved the draft/snapshot, submitted a revision and displayed the real missing-key failure |
| Saved attachment / Remove | Removed the saved attachment from the editable draft |
| Explicit generation retry | Created revision 3 while retaining revision 2 and its image snapshot |
| Conflict / Reload saved draft | A second-tab save produced 409 on stale editing; Reload restored the saved prompt |
| Offline / Reconnect | Showed disconnection without discarding the prompt; cleared the notice after reconnection |
| Revision history / Restore | Restored earlier source/style and retained links to independent timelines |
| Original video | Played, paused and sought to six seconds; native controls present |
| Original download | Saved the verified original MP4 |
| Open / reopen timeline | Reached the generated editor and reused its saved timeline |
| Newer-revision notice / Append | Explicitly appended the newer asset without replacing existing tracks |
| Independent newer timeline | Opened a landscape timeline separate from the edited portrait timeline |
| Edited export | Saved both verified MP4s described above |
| Source preview / Reload | Loaded the separate-origin, opaque sandbox iframe; reload recovered after the clock-tolerance fix |
| Source play / pause / seek | Actual controls advanced/paused the animation and sent bounded seek commands |
| Preview boundary | Parent DOM access threw; a wrong-nonce seek did not change the six-second position |
| Render retry | Queued and completed the separate source-ready fixture through the production UI and Linux coordinator without a model call |

The desktop workspace (1440 px), mobile workspace (390 px), desktop gallery and mobile gallery were inspected. Document width matched viewport width. Measured mobile gallery controls were at least 44 px; the final CSS also enforces a 44 px minimum source seek target. All thirteen samples loaded their offline fonts. Browser checkpoints had no page errors or unexpected failed requests; deliberately offline requests and the diagnosed pre-fix gateway rejection are excluded from that statement.

## Author review

This is an author review, not an independent reviewer approval. The review followed the code-reviewer template and checked the approved design, API ownership/version/request boundaries, generation checkpoints, lease-fenced publication, retention/GC, source sandboxing, timeline preservation, packaging and actual output evidence.

Important findings fixed during verification:

1. The preview gateway reused a renderer-only loopback policy and rejected legitimate preview paths. It now uses exact-scope policy behind separate-origin validation, with HTTP regressions.
2. Cache Storage could block opening the editor after the video download. Optional cache reads are bounded; cache writes no longer delay the usable blob. Two regressions pass.
3. Built-in SVGs lacked standalone namespace/dimensions and the exporter used an unsupported SVG bitmap path. SVGs are valid standalone images, and export decodes them through native Image. Actual overlay export passes.
4. Existing headless detection silently removed audio. Export checks AAC capability and reports unsupported audio instead of dropping it. The actual edited export contains AAC.
5. A renderer deadline could race browser launch/cleanup. Abort propagation and settled-work cleanup now pass the strengthened container check.
6. A gateway clock slightly behind the app rejected a freshly minted capability. A failing regression established the issue; a thirty-second future-bound tolerance fixes issuance skew while keeping expiration/signature checks.
7. New project-kind dispatch needed to preserve invalid-ID behavior. The page now only queries kind for valid UUIDs. The candidate-page run passes its malformed/missing-project cases; its unchanged missing-auth mock still fails.

Deferred checks: a live provider run, a fresh URL-clipping smoke flow and a completed cold coordinator dependency-install build. These are explicit environment prerequisites, not an independent approval to deploy. New audio generation, editable generated HTML layers and arbitrary output dimensions remain the approved first-release non-goals.

## Antislop Delivery Gate

Scope: the new Hyperframes interface and touched generated-media/editor actions. During mode was selected by the user; the approved mockup supplies direction. This interface gate does not erase the verification limits above.

- R-02 PASS: targeted new UI/copy/comment scan found no em dashes.
- R-03 PASS: inspected 1440/390 px layouts; no horizontal overflow; measured mobile gallery controls meet the 44 px target and source seek CSS enforces the same minimum.
- R-17 PASS: no marketing statistics are displayed.
- R-18 PASS: no testimonials or fictional people are displayed.
- R-23 PASS: sample artwork, fonts and navigation were approved during design.
- R-24 PASS: home/workspace/timeline/settings links target implemented routes; the upstream FRAME link opened.
- R-25 PASS: 71 workspace and 181 gallery text nodes were measured; minimum ratios were 7.11:1 and 5.10:1. Sample backgrounds/pseudo-elements were visually checked.
- R-26 PASS: native controls have the recorded actions above; unavailable download/import actions are visibly disabled.
- R-27 PASS: empty gallery/draft, loading/upload/render, disconnected/conflict and failed-generation states were exercised.
- R-28 PASS: no FAQ was added.
- R-32 PASS: Tab focus, native activation, modal Escape and focus return were checked.
- R-33 PASS: UI and CSS were edited directly with source patches.
- R-34 PASS: no new theme toggle or additional theme was shipped.
- R-35 PASS: the app ran, production build passed, control actions and browser/export evidence are recorded here.
- R-36 PASS: no unmeasured speed, security or customer claims appear in the interface.
- R-37 PASS: approved direction and ENERGY 2 / RHYTHM 2 / MOTION 1 are recorded in `DESIGN.md`.
- R-38 PASS: samples say they are examples; generated results in this report are explicitly labeled fixtures.
- R-39 PASS: native controls, accessible names, visible field labels, pointer/disabled states, focus outlines and reduced-motion CSS were inspected; videos have pause controls.
- R-40 PASS: video/image/iframe dimensions or aspect ratios reserve their space; fonts are local; no invented performance score is reported.
- R-01 PASS: the existing lime accent marks action/selection; sample color treatments demonstrate named starter guidance.
- R-04 PASS: no decorative generic icon set was introduced; actions are labeled in text.
- R-06 PASS: application typography preserves continuity; each starter demonstrates its specified licensed typefaces.
- R-07 PASS: grids occur in relevant starter samples, with their purpose recorded in `DESIGN.md`.
- R-08 PASS: decorative button arrows were not added.
- R-09 PASS: revision/status labels communicate saved states; no marketing badges were added.
- R-10 PASS: the gallery uses an opaque surface and a dim backdrop, without stacked glass effects.
- R-12 PASS: modal shadow communicates elevation; sample poster shadows demonstrate that starter.
- R-13 PASS: no distributed glow decoration was added.
- R-14 PASS: comparable starter windows intentionally share dimensions so palette/type differences are easy to compare.
- R-19 PASS: UI motion is limited to interaction feedback and honors reduced motion; content playback has controls.
- R-22 PASS: sample artwork demonstrates motion-graphics styles; no unrelated stock illustration was added.
- Liveliness/dials PASS: ENERGY 2 / RHYTHM 2 / MOTION 1 are explicit and match the inspected screens.
- Liveliness/focus PASS: output preview anchors the workspace; selected artwork anchors the gallery.
- Liveliness/spacing PASS: preview, composer and history are separated; related fields remain grouped.
- Liveliness/accent PASS: lime is reserved for primary action and selection.
- Liveliness/identity PASS: sample frames, trim-line gestures and version marks repeat the existing editing identity.
- Liveliness/design read PASS: approved direction preceded implementation and is preserved in the design document.
- C-1 PASS: major visual/copy choices have written purposes in `DESIGN.md`.
- C-2 PASS: all new action types are covered by the recorded control checks; unavailable operations are disabled.
- C-3 PASS: sections serve prompt, style choice, preview and revision history rather than a marketing template.
- C-4 PASS: narrow/desktop, loading/failure/conflict/offline states and keyboard/modal behavior were checked.
- C-5 PASS: no fabricated testimonials, usage statistics or performance claims are displayed.
- R-05 PASS: this is a working studio layout with a preview and history, not a generic landing-page sequence.
- R-11 PASS: rectangular samples and modest control radii distinguish artwork from controls.
- R-15 PASS: actions name their outcomes: create video/version, apply style, original download, timeline and retry.
- R-16 PASS: new copy uses product actions and states without AI marketing buzzwords.
- R-20 PASS: the editing frames, actual style catalogue and preview-led composition supply specific identity.
- R-21 PASS: dark/cream/lime follows Klipmatic's approved existing brand.
- R-29 PASS: workspace uses neutral surfaces, cream text and one lime accent; starter palettes are separate example content.
- R-30 PASS: the feature follows the approved Klipmatic mockup rather than cloning another product.
- R-31 PASS: color, layout, type, spacing, cards and artwork each have a written reason.

## Local evidence

Detailed logs, probes, screenshots and fixture MP4s remain in the ignored `.superpowers/sdd/2026-12-12-hyperframes-projects/` directory of the attached worktree. Key files: `next-build-final.log`, `final-feature-tests.log`, `final-recheck.log`, `final-vitest-v2.log`, `final-pytest.log`, `ui-evidence.json`, `ui-extra-evidence.json`, `contrast-evidence.json`, `export-v1-probe.json`, `export-v2-probe.json`, `edit-before-revision.json`, `edit-after-append.json`, `export-overlay.png`, `export-contain.png`, and `render-evidence/acceptance.json`.

After verification, the local Python worker, task browser, three SSH tunnels and four task-owned VPS containers were stopped. The smoke queue had no queued/running work; all task ports were confirmed closed. Containers, volumes and evidence are retained for a later credential-backed run. Existing VPS services were not changed.

The staged authored diff passed `git diff --cached --check`. Vendored OFL license copies were excluded from that whitespace-only check because they retain upstream trailing spaces. The staged file list contains no private environment files, generated videos, logs, build output or test credentials.
