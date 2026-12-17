# Klipmatic Editor Reliability and Generation Speed Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans to implement this plan task by task. Steps use checkboxes for tracking.

**Goal.** Open an empty timeline, make authored starters immediately editable and promptable, shorten the wait for AI-generated layers, and recover interrupted edits and saves.

**Architecture.** The Next.js editor inserts native layer data. The Python worker streams validated plans and patches into Postgres checkpoints. IndexedDB journals draft changes and completed browser exports alongside the existing ownership, version, and export lease checks.

**Tech stack.** TypeScript, React, Postgres, Python, NDJSON over SSE, IndexedDB, WebCodecs, Vitest, Pytest, Puppeteer.

**Spec.** `docs/superpowers/specs/2026-12-17-klipmatic-editor-reliability-and-generation-speed-design.md`

## Global constraints

- The empty row and catalog preview carry no timeline content. An explicit action creates or changes a revision.
- Publish each validated generation slot independently. Preserve ready and manually settled slots across retries.
- A prompt edits only the selected layer or the existing members of the selected starter. A more recent prompt owns its targeted members.
- Encoding starts with an explicit **Render MP4**, **Render ready layers**, or **Retry render** action and runs in the browser.
- Qualify model changes against at least 30 matched pairs per mode. Keep `max` as the fallback and initial default.
- Use the existing English editor terms and test with a local database or isolated staging identity.

## Review focus

- An empty timeline stays editable when opening a catalog entry and when removing the final layer. Task 1 covers both.
- A newer single-member prompt can race an older group result. Task 3 covers publication and review.
- A valid effect can arrive before its target or after a rejected record. Tasks 2 and 4 cover publication and retry.
- An interrupted autosave can reach Postgres before reload and be followed by a different edit. Task 5 covers reconciliation.
- A reload during upload must recover the same MP4 only for the verified owner and revision. Task 6 covers ownership and completion races.

### Task 1. Empty timeline and manual starters

**Files.** `packages/hyperframes/src/layer-modules.ts`, `apps/web/components/hyperframes/{HyperframeEditor,LayerBoard,LayerStyleBrowser,LayerTimeline}.tsx`, `apps/web/test/layerModules.test.ts`.

- [ ] Test that `insertLayerModule(scene, id, instance, frame, presentation, options?)` returns valid native layers, with independent instances and stable member identities. Include default artwork, optional owned images, a targeted effect, landscape and portrait bounds.
- [ ] Run `bun run test apps/web/test/layerModules.test.ts` and observe failure until the catalog exists.
- [ ] Add `LAYER_MODULES` and compile manual insertion and worker descriptors from the same definitions. Keep the current style library as a browse and insert entry point. Show one **Empty layer** row when the timeline has neither ready nor pending layers. Add **Add starter** and select the inserted layer or group.
- [ ] Run the catalog and editor tests and verify open, preview, insert, select, empty after deletion, and zero generation or rendering from insertion.
- [ ] Commit the standalone manual starter changes.

### Task 2. Generation milestones, effort settings, and stream recovery

**Files.** `apps/downloader/app/hyperframes/{layer_stream,layer_generation}.py`, `packages/db/migrations/0014_hyperframe_stream_milestones.sql`, `apps/web/lib/hyperframes/generationProgress.ts`, `apps/web/components/hyperframes/LayerGenerationStrip.tsx`.

- [ ] Test malformed NDJSON and a rejected layer between valid records. Test a corrected retry, an invalid first plan, loss of lease, and preservation of prepared effects. Test requested effort and the first visible-text callback over a synthetic SSE response.
- [ ] Run `python -m pytest tests/test_hyperframe_layer_stream.py` from `apps/downloader` and the DB progress tests.
- [ ] Expose `provider_records(key, prompt, *, effort, on_text, http=None)`. Persist first provider text, accepted plan, first accepted layer, and requested configuration per attempt. Add separate environment settings for scene, add, and change. Extend ETA cohorts and show elapsed time since the last accepted progress in the editor. Reject individual bad records once the plan or fixed slots exist, and preserve fatal transport and database failures.
- [ ] Repeat the stream and DB tests, including the existing retry and progress tests.
- [ ] Commit the worker recovery and timing changes.

### Task 3. Group and single-layer starter prompts

**Files.** `apps/web/lib/hyperframes/layers.ts`, `apps/web/components/hyperframes/{LayerBoard,LayerInspector,useLayerEditor}.tsx` or the existing hook module, `apps/downloader/app/hyperframes/{layer_generation,layer_prompt}.py`.

- [ ] Test a group prompt that changes a background and headline in one commit and undo entry. Test a missing member, an overlapping edit requiring review, a newer member prompt, and one unrelated layer outside the request.
- [ ] Run `bun run test apps/web/test/hyperframesLayers.test.ts apps/web/test/useLayerEditor.test.tsx` and the scoped Pytest fixtures to establish coverage.
- [ ] Extend the scoped prompt request with `groupId?: string`. Snapshot the group member IDs and values under the scene lock. Validate one response of member patches before a single atomic checkpoint. Add `LayerGroupSuggestion` to the scene DTO and review selected fields with current-value and prompt-order checks. Continue using `targetId` for existing single-layer requests.
- [ ] Repeat the scoped tests and check failed group retry and undo on the normal Inspector path.
- [ ] Commit scoped starter edits.

### Task 4. Luna module selection and assembly

**Files.** `apps/web/lib/hyperframes/{types,validation,revisions,layers}.ts`, `apps/web/components/hyperframes/{EditorPromptPanel,PromptComposer,HyperframeEditor,useHyperframeProject}.*`, `apps/downloader/app/hyperframes/layer_modules.py`, `apps/downloader/app/hyperframes/layer_generation.py`.

- [ ] Test `generationMode: 'modules'` submission from an empty editor and from a ready revision with owned images. Exercise accepted modules, a freeform fallback, unknown module, over-budget plan, and a retried slot. Assert carried layers retain existence, values, and order.
- [ ] Run the revision DB tests and module generation fixtures.
- [ ] Add the explicit **Generate with starters** action and freeze the compiled shortlist in the request. Copy the owned source timeline into the new revision. In `expand_module_plan(event, catalog, document)` resolve beat times, local layer IDs, and link targets. Commit authored layers and pending input slots atomically with the plan. The layer stream subsequently fills just the pending slots. Retry from the frozen pending layer drafts and scene definitions.
- [ ] Repeat the generation tests. Exercise the ordinary **Generate** and existing chosen-style paths.
- [ ] Commit modular generation.

### Task 5. Durable editor drafts

**Files.** `apps/web/lib/hyperframes/editorRecoveryStore.ts`, `apps/web/components/hyperframes/{useLayerEditor,layerEditorClient,LayerBoard}.*`, `apps/web/test/useLayerEditor.test.tsx`.

- [ ] Test interrupted saves before and after server commit, a nonoverlapping remote field, a remote layer arrival, a conflicting field, and two abandoned drafts for one revision.
- [ ] Run the editor hook and delta tests.
- [ ] Journal `{ ownerId, projectId, revisionId, draftId, sequence, baseVersion, base, delta }` in IndexedDB and acknowledge the saved sequence. Reconcile per-field values and structure against the latest composition. Rebase disjoint changes, retain overlaps for review or fork, preserve other tabs' entries, and report browser storage failure while keeping editing available.
- [ ] Repeat the hook tests and verify reload in a browser with IndexedDB.
- [ ] Commit durable drafts.

### Task 6. Durable browser save

**Files.** `apps/web/lib/hyperframes/{editorRecoveryStore,browserSave}.ts`, `apps/web/components/hyperframes/{useBrowserLayerExport,LayerBoard}.*`, `apps/web/test/browserLayerExports.test.ts`.

- [ ] Test restoration of a matching encoded Blob after a reload, restoration during an active lease, stale/mismatched owners, lost successful responses, and quota fallback.
- [ ] Run the browser export contract and hook tests.
- [ ] Store the encoded file and digest against its owner, revision, and export ID before upload. Restore upload and download actions and verify status with the existing APIs. Reclaim the same export when the existing lease expires, upload the same bytes, and clear the record after server acknowledgement or discard.
- [ ] Repeat the browser export tests. Verify **Retry save** invokes no encoder.
- [ ] Commit durable save.

### Task 7. Qualification

**Files.** `apps/web/scripts/staged-browser-export.mjs`, the existing staging fixture, and a reproducible provider benchmark under `apps/downloader/scripts`.

- [ ] Exercise the deterministic 48-layer, 900-frame science fixture through the worker and editor. Include a malformed middle record, an interrupted autosave and reload, an interrupted MP4 upload and reload, Saved Videos playback, and zero server render jobs.
- [ ] Benchmark `max` against `medium` for scenes and `low` for scoped add and change. Compare modules and freeform separately at the same effort. Record time to first prompt-specific result, median and p95 completion, validity, retries, and blind output assessment. Keep production defaults unless they qualify.
- [ ] Run `bun run test`, `bun run typecheck`, `bun run build`, and `python -m pytest` with a disposable database. Record any environment-dependent check that remains pending.
