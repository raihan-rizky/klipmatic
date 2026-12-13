# Timeline-first Hyperframes Implementation Plan

> **For agentic workers:** Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task by task. Check each step after verifying it.

**Goal** — A signed-in user opens `/editor`, generates a video using the default 9Router key on `pos-vps`, and edits the first finished MP4 in place.

**Architecture** — The existing Hyperframes project and revision APIs own the draft and the generation job. One React controller owns the prompt through the transition from an empty timeline to the existing clip editor. The Python worker selects the provider. The existing Node coordinator and isolated Chromium renderer produce the MP4.

**Tech stack** — Next.js App Router, React, TypeScript, Bun 1.3.13, Vitest, Python, pytest, PostgreSQL, S3-compatible storage, Docker Compose and Nginx.

**Spec** — [Approved editor and 9Router design](../specs/2026-12-13-timeline-first-hyperframes-design.md).

## Global constraints

- Use the existing account and project-ownership checks and Indonesian product copy. Initial settings are Auto, portrait, 15 seconds and 30 fps.
- Opening a fresh editor is read-only. The first ready render supplies the timeline's media, dimensions and duration. A user explicitly appends each later version.
- Provider order is operator `LLM_*`, legacy `NEBIUS_*`, owner key, then the Hyperframes-only 9Router default. The Python worker alone receives the shared key.
- Use the pinned renderer, Chromium sandbox, private render network and existing generation/retry limits. Release actions require a separate request.

## Review focus

1. A user signs in from a bookmarked project and revision. The return link reconstructs the local editor address and enforces ownership.
2. The server accepts a generation but its response is lost. A reload recovers the original request and frozen input.
3. The first render finishes while someone is editing the next prompt or selecting a file. The handoff retains that work and the active revision's identity.
4. A saved personal key fails to decrypt or the shared router rejects a request. Neither condition initiates another provider call.
5. The host can reach 9Router but the worker container cannot. Validate the authenticated generation from the worker's network and keep provider credentials confined to that worker.

---

### Task 1 · Select the default provider in the Python worker

**Files** — Modify `apps/downloader/app/crypto.py` and `apps/downloader/app/hyperframes/generation.py`. Create `apps/downloader/app/hyperframes/provider.py` and `apps/downloader/tests/test_hyperframes_provider.py`. Extend `apps/downloader/tests/test_hyperframes_checkpoints.py` for the dispatch boundary.

**Interface** — `find_api_key(conn, user_id, provider=None) -> ApiKeyRecord | None` returns `None` only for an absent row. Preserve the required-key behavior of `load_api_key` for existing callers. `hyperframe_provider(conn, user_id) -> ApiKeyRecord` supplies the existing OpenAI-compatible adapter with the selected credential.

- [ ] Write precedence, incomplete-configuration and failure tests. Assert `selected.id == "env:9router"` for an owner with no stored key and a complete fallback. Assert that a personal key wins over the fallback, an operator key wins over both, and a decryption error propagates. A rejected shared request must record one dispatch and a shared-service error.
- [ ] Run `python -m pytest tests/test_hyperframes_provider.py tests/test_hyperframes_checkpoints.py` in `apps/downloader` against an isolated test database. Confirm the new cases fail for the missing behavior.
- [ ] Read `HYPERFRAMES_9ROUTER_API_KEY`, `HYPERFRAMES_9ROUTER_BASE_URL` and `HYPERFRAMES_9ROUTER_MODEL` together. Report a partial fallback before dispatch. Apply the resolver to both initial generation and repair. Give shared credential failures a stable user-facing service error while preserving the existing response checkpoints.
- [ ] Run the focused tests with `tests/test_crypto_interop.py` and `tests/test_llm.py`. Commit the passing worker change by path.

### Task 2 · Preserve editor addresses and pending draft requests

**Files** — Create `apps/web/lib/hyperframes/editorLocation.ts`. Update `apps/web/app/login/page.tsx`, `apps/web/components/PasswordAuthForm.tsx` and `apps/web/app/auth/callback/route.ts` for editor return links. Extend `apps/web/components/hyperframes/useHyperframeProject.ts` and its tests. Add `apps/web/test/editorLocation.test.ts` and extend `apps/web/test/PasswordAuthForm.test.tsx`.

**Interfaces** — `editorHref(projectId?: string, revisionId?: string): string` builds the canonical draft URL. `editorReturnPath(value: unknown): string` reconstructs a recognized local editor destination or returns `/`. Extend `useHyperframeProject(initial?, projectId?, options?)` with the account scope and optional project-created and revision-acknowledged callbacks. Keep the dedicated workspace's existing navigation behavior as its default.

- [ ] Pin bookmark round trips and invalid destinations. Assert `editorReturnPath(editorHref(projectId, revisionId)) === editorHref(projectId, revisionId)`. Test a different origin, a local URL with an invalid project ID, and the ordinary home login. Add a hook test that unmounts after a lost response and verifies the same request key and frozen body on recovery.
- [ ] Run `bun run test apps/web/test/editorLocation.test.ts apps/web/test/useHyperframeProject.test.tsx apps/web/test/PasswordAuthForm.test.tsx` and observe the new failing cases.
- [ ] Build fresh and resumable addresses from validated IDs. Extend sign-in and authenticated registration to return to the validated local editor destination.
- [ ] Keep a creation key per account and editor draft, scoped across a refresh. Persist the exact pending submission or retry until acknowledged, scoped to the account and project. Reconcile with the server's revision state before replaying. A deliberate new submission gets a new key. A read-only visit creates zero records.
- [ ] Run the focused cases plus `apps/web/test/hyperframesRoutes.test.ts` and `apps/web/test/HyperframeWorkspace.test.tsx`. Commit the navigation and controller changes by path.

### Task 3 · Open the first clip and keep the prompt in the editor

**Files** — Create `apps/web/app/editor/page.tsx`, `apps/web/components/hyperframes/HyperframeEditor.tsx`, `EditorPromptPanel.tsx` in the same component directory, and `apps/web/test/HyperframeEditor.test.tsx`. Update `apps/web/app/page.tsx`, `apps/web/components/AppShell.tsx`, `apps/web/components/ClipEditor.tsx`, `apps/web/components/editor/EditorWorkspace.tsx`, `apps/web/app/clips/[id]/page.tsx` and `apps/web/components/hyperframes/hyperframes.module.css`.

**Interface** — `HyperframeEditor({ ownerId, initialProject?, targetRevisionId?, generationEnabled })` owns the controller for a direct-entry session. `ClipEditor` accepts an optional in-editor prompt panel. A generated clip opened by bookmark initializes that panel from its own project. Existing candidate-clip callers can continue passing only `clipId`.

- [ ] Write interaction cases for an empty editor with zero POSTs, one timeline-open call for a ready target, a failed render followed by retry, and a second ready revision that waits for **Tambahkan v…**. During the first handoff, assert the edited prompt text and selected `File` survive. Assert an unresolved save conflict remains actionable. Verify another owner's project or a revision from a different project cannot open.
- [ ] Run `bun run test apps/web/test/HyperframeEditor.test.tsx` to observe the missing behavior.
- [ ] Use `currentAppUser` and `getHyperframeProject` on the editor page. Resolve the target from an explicit owned revision, then the active revision, then the server's selected revision. Link **Buka editor** from home and the header.
- [ ] Use the existing composer, styles, revision history and job statuses. Render a responsive prompt slot once in the editor. Provide an empty preview and track until media is ready. Keep the prompt directly accessible on narrow screens.
- [ ] Open the targeted ready revision through the existing idempotent timeline endpoint and switch the URL to `/clips/<clipId>`. In the direct-entry session, mount the normal clip editor under the surviving controller. On a hard reload, the canonical clip route reconstructs the generated editor. Reuse the current append operation, autosave flush and undo history for later completed versions.
- [ ] Run the new interaction tests, `apps/web/test/EditorWorkspace.test.tsx`, `apps/web/test/hyperframesTimeline.test.ts` and the web typecheck. Commit the editor changes by path.

### Task 4 · Wire the runtime and verify an actual video

**Files** — Modify `docker-compose.build.yml`, `docker-compose.production.yml`, `docker-compose.hyperframes.yml`, `.github/workflows/coolify.yml`, `deploy/trigger.py`, `deploy/build-production.sh`, `.env.example`, `deploy/README.md` and `docs/hyperframes.md`. Create `deploy/hyperframes-9router-nginx.conf` and extend `.github/tests/test_deploy_trigger.py` for image-list and configuration coverage.

**Interfaces** — The coordinator consumes `HYPERFRAMES_RENDERER_URL`, database and storage settings. Supply the router tuple through a worker-only runtime env file. Web consumes `HYPERFRAMES_ENABLED` and `HYPERFRAMES_APP_ORIGIN`. Keep the private endpoint configurable for the installation's Docker gateway.

- [ ] Test that both Hyperframes images appear in the build, workflow, pull and runtime lists. Assert the renderer has only its internal network and that a sentinel worker key reaches only the Python worker in the resolved service configuration. Run `python -m pytest .github/tests` and observe the new assertions fail.
- [ ] Include the existing coordinator and isolated renderer in the runtime. Wire the flag and origin, worker-only env file and health dependencies. Provide an Nginx configuration restricted to the app subnet and bridge listener for `/v1/models` and `/v1/chat/completions`. Package the configuration for a later release.
- [ ] Provision a 9Router client credential into the ignored worker-only verification configuration using the authorized installation. Keep its value out of logs, command-line arguments, screenshots, browser responses and published artifacts. Run the actual worker through the private connection and record the model that returns a valid composition.
- [ ] Run the manifest tests and validate Compose with disposable values. Use isolated DB/storage and the pinned Linux renderer for a signed-in account with zero saved keys. Open `/editor`, generate, refresh while pending, open a second tab, play the first clip, trim, reload, export, and probe the MP4 with `ffprobe`. Record codec, frame dimensions, duration and the single clip ID shared by the two tabs.
- [ ] Verify a second version requires an explicit append, then reopen existing dedicated and candidate links. Check desktop and narrow mobile layouts. Record test results and any environment limits in `docs/superpowers/verification/2026-12-13-timeline-first-hyperframes.md`. Commit the verified packaging and documentation changes locally.
