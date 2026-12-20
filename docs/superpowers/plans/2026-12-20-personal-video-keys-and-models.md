# Personal video keys and model selection implementation plan

> **For agentic workers:** Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task by task. Check each step after verification.

**Goal:** Let a guest or member finish the same video with Luna or their own selected model after a recoverable failure, and offer a personal key when included capacity runs out.

**Architecture:** Persist the funding choice per attempt in the existing PostgreSQL queue. The web app performs authenticated model discovery. The Python generation worker consumes a saved-key reference or a sealed single-use handoff and feeds the existing scene validator.

**Tech stack:** Next.js, TypeScript, PostgreSQL, Python/httpx, Docker Compose, Vitest and pytest.

**Spec:** [Approved design](../specs/2026-12-20-personal-video-keys-and-models-design.md)

## Execution scope

The owner chose native execution and fast local verification. Use focused web and worker unit tests, a TypeScript check and an in-memory PostgreSQL quota regression. This scope supersedes the browser, staging, full-suite and live-provider verification steps below.

## Global constraints

- Luna is the default. **Retry with Luna** is primary. **Retry with my key** always requires an explicit selection. Use the existing locale and controls on each screen.
- Preserve guest 3/month, registered 5/month, shared cap 200, alert at 100, one successful guest prompt edit and the 1M editing-token allowance per video as configurable defaults. Preserve the verified operator exemption and access controls.
- Personal-key generation uses zero included videos. Default unused handoff lifetime is 30 minutes. One confirmation authorizes one personal model call. Model discovery performs metadata requests only.
- Reuse the current VPS, database and worker. Keep credentials out of persisted browser state, queue payloads, logs and analytics.

## Review focus

- A late model-list response after switching keys or accounts must never replace the new user's selection (task 4).
- A saved default changes after the job is queued. Use the confirmed model. If the key or endpoint changes, request authorization again (tasks 2 and 3).
- Two tabs pick different retry sources for the same unfinished video. Admit at most one active attempt (task 1).
- A worker loses its lease after sending the request. Preserve any ready layers and require explicit authorization for another paid attempt (task 3).
- An older project has a recoverable Luna job. A personal retry must use the newly confirmed source even when legacy recovery could reuse that job (task 5).

---

### Task 1. Persist funding and enforce it at admission

**Files:** Add `packages/db/migrations/0022_personal_video_keys.sql` and register it with the repo migration runner. Update `packages/db/src/schema.ts`, `apps/web/lib/generation/allowance.ts`, `policy.ts`, `operator.ts` and `apps/web/components/OperatorControls.tsx`. Add `packages/db/test/personalGenerationAdmission.test.ts`.

**Interface:** Every admitted generation has a funding source of `luna` or `personal`. Old rows and existing clients default to Luna. Store owner, provider, endpoint, exact model and credential reference/version with each personal attempt. Public API clients cannot set exemption or authorize their own funding record.

- [ ] Write real PostgreSQL tests asserting that a guest with three successes can queue a personally funded job, the fourth sponsored job is refused, and the personal success increments neither the public total nor the threshold alert. Race competing sources on the same origin with different request keys and assert one active run. Exercise operator exemption, account upgrade, edits on completed personal videos, failure settlement and period rollover.
- [ ] Run `bun run test packages/db/test/personalGenerationAdmission.test.ts` against a disposable migrated database. Verify failure on missing funding-aware admission.
- [ ] Extend the admission and settlement functions from 0021 in the new migration. Keep the existing policy row lock, origin uniqueness and successful-video accounting. Apply Luna-only filters to all included-balance queries and alerts. Retain tier, storage, burst and edit-budget checks on ordinary accounts. Add guest/member switches, provider families and handoff lifetime to versioned settings. Group personal attempts, completed videos, refusals and estimated/reported tokens in operator reporting.
- [ ] Repeat the database tests and `bun run test apps/web/test/generationPolicy.test.ts apps/web/test/operator.test.ts`. Commit the passing migration and policy changes.

### Task 2. Resolve credentials and fetch models

**Files:** Extend `apps/web/lib/apiKeys.ts`; add `apps/web/lib/modelDiscovery.ts`, `apps/web/lib/generation/oneTimeKey.ts` and `apps/web/app/api/keys/models/route.ts`. Extend `apps/web/app/api/keys/[id]/route.ts` for owner-scoped default-model updates. Use the existing seal and unseal helpers in `packages/db/src/crypto.ts` and `apps/downloader/app/crypto.py`. Add the shared host tmpfs bind to `web` and `worker` in `docker-compose.production.yml` and document provisioning and cleanup in `deploy/README.md`.

**Interface:** `POST /api/keys/models` accepts either a saved key ID or a transient provider, endpoint and secret, with optional cursor. Return `{models: [{id, label, compatibility}], nextCursor}`. A confirmed one-time credential yields an opaque reference bound to the owner and request key. A saved reference includes a version covering credential and destination, independent of default model.

- [ ] Add `apps/web/test/modelDiscovery.test.ts` and `apps/web/test/oneTimeKey.test.ts`. Assert two-page results for each family, exact gateway IDs, capability filtering, unsupported listing, expired credentials and bounded timeouts. Reject private destinations, cross-origin redirects and foreign saved IDs. Assert cancellation, expiry, duplicate claims and saving a different default preserve the expected credential version.
- [ ] Run `bun run test apps/web/test/modelDiscovery.test.ts apps/web/test/oneTimeKey.test.ts` and confirm the missing interfaces fail.
- [ ] Implement authenticated listing using the provider roots and pagination formats in the spec. Validate the actual connection destination, including resolved addresses. Return bounded, sanitized responses with private cache controls. Resolve both discovery and generation using the same destination policy. Bind/pin the destination on the actual Python worker connection too. Validate and encode native model path segments. Support manual model IDs for gateways without listing.
- [ ] Stage only confirmed one-time credentials in a single size-limited, permission-restricted tmpfs shared by the two services. Use exclusive creation, atomic claim and expiry cleanup. Clean up orphaned handoffs from failed admissions. Check for the shared mount at deployment and disable one-time admission if unavailable. Keep Luna available.
- [ ] Repeat both tests. Verify a synthetic handoff in separate web and worker containers, including expiry and a worker restart. Commit.

### Task 3. Dispatch one authorized request and stream the selected model

**Files:** Update `apps/downloader/app/hyperframes/provider.py`, `metering.py`, `layer_stream.py` and `layer_generation.py`. Add `personal_stream.py` beside them for the native stream decoders. Test in `apps/downloader/tests/test_personal_video_stream.py` and `test_generation_metering.py`.

**Interface:** Resolve the immutable funding selection by owner and run ID under the current lease. Reuse `provider_records` and its text/usage callbacks. Pass the same validated scene records to all downstream generation modes.

- [ ] Add scripted provider fixtures for OpenAI-compatible, Gemini and Anthropic-compatible streams. Assert the selected model, native request format, references, text records, finish state and late usage. Verify interruption, refusal, unsupported inputs and missing usage preserve truthful accounting. Simulate two leases, a crash after dispatch, key deletion/rotation, a changed default model and a guided storyboard needing repair.
- [ ] Run `uv run pytest tests/test_personal_video_stream.py tests/test_generation_metering.py` from `apps/downloader`. Confirm the personal dispatch cases fail first.
- [ ] Resolve the exact saved or staged credential immediately before sending. Claim the one authorized dispatch durably using the existing lease and call ledger before opening the stream. Suppress automatic transport retries, redelivery and guided repair on a claimed personal attempt. A crash with uncertain dispatch becomes an explicit retry decision. Continue normal Luna repair behavior. Enforce personal funding on follow-up AI edits to completed personally funded videos.
- [ ] Repeat both suites, checking that failure before dispatch produces zero outgoing model calls, and duplicate delivery after dispatch produces one total. Commit.

### Task 4. Add model discovery to key settings and the editor

**Files:** Add `apps/web/components/ModelPicker.tsx`. Extend `apps/web/components/ApiKeyForm.tsx`, `apps/web/components/settings/ApiKeyCard.tsx` and `apps/web/lib/apiKeyForm.ts`. Add `apps/web/test/ModelPicker.test.tsx`.

**Interface:** The picker takes a credential selection and a controlled model ID. It emits the selected exact ID. Only an explicit save in settings updates the registered user's default. The editor receives a single-action override.

- [ ] Write UI tests for fetch, search by name/ID, load more, refresh, manual entry, disappearing models, empty/error states and keyboard selection. Resolve an old response after changing credentials or signing out and assert the list stays cleared. Verify one-off model B leaves saved model A intact.
- [ ] Run `bun run test apps/web/test/ModelPicker.test.tsx` and verify failure.
- [ ] Connect the picker to task 2. Keep typed credentials and bounded model-list caches in memory, scoped to the current session and credential. Discard stale responses. Show provider billing and destination on confirmation. Clear typed credentials on confirmation, cancel and identity change.
- [ ] Repeat the picker suite and existing key form tests. Check focus return and a narrow mobile viewport. Commit.

### Task 5. Connect funding, recovery and release verification

**Files:** Update `apps/web/app/api/hyperframes/projects/[[...path]]/route.ts`, `apps/web/lib/hyperframes/revisions.ts`, `layers.ts` and `requests.ts`. Connect `PromptComposer.tsx`, `EditorPromptPanel.tsx`, `LayerGenerationStrip.tsx`, `useHyperframeProject.ts`, `useLayerEditor.ts` and their callers under `apps/web/components/hyperframes`. Extend `apps/web/test/LayerGenerationStrip.test.tsx` and `HyperframeEditor.test.tsx`.

**Interface:** The submit, layer retry/resume and legacy retry-generation actions accept an optional confirmed funding selection. Omission by a legacy client selects Luna on eligible original generation and retry requests. Persist only the public selection/opaque reference in a receipt. Return the existing job/revision on identical replay. Reject reusing a receipt for different inputs.

- [ ] Write tests for a guest with one credit left retrying Luna after failure, an exhausted guest finishing the same draft with a one-time key, and an operator retrying without entering a key. Test cancelling the picker, returning to Luna after personal-key failure, competing buttons, preserved uploads/layers, and zero secret material in the persisted retry journal. Exercise both legacy retry recovery and current layer resume.
- [ ] Run `bun run test apps/web/test/LayerGenerationStrip.test.tsx apps/web/test/HyperframeEditor.test.tsx` and confirm the missing choices fail.
- [ ] Thread the funding reference through admission, comparing the source/model before recovering any existing job. Use project locking and the request receipt across both buttons. Keep failed drafts resumable and display provider and exact model in run history. On exhaustion, show reset or pending capacity and the personal-key action. Distinguish provider interruptions from storage/render failures. Keep **Retry with Luna** primary for recoverable generation failures.
- [ ] Run the focused suites, `bun run test`, `bun run typecheck`, `bun run build` and the downloader tests. With controlled providers and disposable PostgreSQL, use the editor as guest and member through discovery, submission, failure, Luna retry and export. Verify one outbound call per personal confirmation and compare public counters before and after. Repeat on a narrow viewport with a keyboard.
- [ ] Rehearse rollout on the staging Compose stack with pre-existing projects, keys and an active Luna retry. Migrate and start compatible workers before opening personal admissions. Exercise disabling admission and draining personal jobs before an older worker resumes. Commit the verified changes and record the exact checks and any remaining gaps.
