# Candidate Clip Hyperframes Promotion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Promote an analyzed candidate clip into an idempotent Hyperframes project/revision wrapper so **Edit klip** opens the full HyperframeEditor shell while preserving the candidate timeline as the primary video.

**Architecture:** Add a nullable `hyperframe_revisions.imported_clip_id` link and a transactional `promoteCandidateClip()` operation. Candidate entry points call that operation and navigate to `/editor?project=...&revision=...`; `HyperframeEditor` recognizes the explicit candidate-linked revision and renders the existing candidate `ClipEditor` with `EditorPromptPanel` without calling the generated-media timeline endpoint. Generated and layered Hyperframes revisions keep their existing flows.

**Tech Stack:** TypeScript, Next.js App Router, PostgreSQL/Drizzle schema and SQL migrations, React Testing Library, Vitest, existing Hyperframes route/access helpers.

**Spec:** `docs/superpowers/specs/2026-12-24-candidate-clip-hyperframes-promotion-design.md`

## Global Constraints

- Promotion requires `tier.access && tier.manual`; it does not require `tier.generate` or `HYPERFRAMES_ENABLED=true`.
- When generation is unavailable, the Hyperframes shell and candidate timeline remain editable; only prompt-generation actions are disabled.
- The imported revision stays `source_status='pending'` and `render_status='pending'` with no Hyperframes source/render artifacts or worker job.
- The candidate clip remains the primary video; do not add candidate video to `Composition` or `LayerBoard`.
- Do not copy candidate segments into permanent Hyperframes media or extend the seven-day segment TTL.
- Promotion is owner-checked, transactional, idempotent, and safe under concurrent requests with different request keys.
- New candidate **Edit klip** and **Lanjutkan edit** actions navigate to `/editor?project=<projectId>&revision=<revisionId>`.
- Existing `/editor?clip=<clipId>` and `/clips/<id>` links remain ownership-safe and functional during migration.
- History shows one canonical Hyperframes entry for a promoted candidate; unpromoted candidates keep the existing candidate-clip entry.

## Review Focus

- **Two tabs promote one candidate concurrently:** both callers must receive the same project/revision; test in Task 1 with different request keys and a unique-link assertion.
- **Generation disabled but manual editing allowed:** promotion must succeed and the prompt must be visibly disabled rather than returning `GENERATION_UNAVAILABLE`; test in Tasks 2 and 3.
- **Candidate segment still pending:** the project shell must mount the candidate editor without `/timeline` or a false render-ready status; test in Task 3.
- **Old links after promotion:** `/editor?clip=` and `/clips/<id>` must resolve safely to the canonical project URL without loops or cross-owner access; test in Task 4.
- **History duplication:** a promoted candidate must not produce both a candidate clip row and a Hyperframes project row; test in Task 4 with activity from both the project and clip.

---

### Task 1: Persist and create an imported candidate revision

**Files:**
- Create: `packages/db/migrations/0030_hyperframe_imported_clips.sql`
- Modify: `packages/db/src/schema.ts`
- Create: `apps/web/lib/hyperframes/promotion.ts`
- Create: `apps/web/test/hyperframesPromotion.test.ts`
- Modify: `packages/db/test/migrationContract.test.ts` or add the repository-appropriate migration-contract assertion file

**Interfaces:**
- Consumes: existing `reserveRequest`, `finishRequest`, `lockProject`/owner-query patterns, `DEFAULT_DRAFT`, and the `projects`, `hyperframe_projects`, `hyperframe_revisions`, and `clips` tables.
- Produces: `promoteCandidateClip(sql: Sql, userId: string, clipId: string, requestKey: string): Promise<{ projectId: string; revisionId: string; clipId: string; created: boolean }>` (the API omits `created`); a nullable `hyperframeRevisions.importedClipId` schema field; a partial unique index that permits at most one imported revision per clip.

- [x] **Step 1: Write failing promotion tests**

  Add integration tests named:
  - `creates one pending imported revision for an owned candidate clip`
  - `reuses the request result without inserting another project or revision`
  - `parallel promotion with different request keys returns one wrapper`
  - `rejects a clip owned by another user without creating Hyperframes rows`
  - `rejects a generated clip and a non-candidate clip`
  - `does not enqueue a worker job or create Hyperframes media artifacts`

  Assert the result IDs, `projects.kind='hyperframes'`, candidate title, `selected_revision_id`, `active_revision_id is null`, `imported_clip_id`, pending statuses, null artifact keys, no jobs, and unchanged candidate `edit_spec`/`edit_version`.

- [x] **Step 2: Run the new tests and verify they fail**

  Run: `bunx vitest run apps/web/test/hyperframesPromotion.test.ts`

  Expected: FAIL because the promotion operation and imported-clip schema field do not exist.

- [x] **Step 3: Add migration and Drizzle schema**

  In `packages/db/migrations/0030_hyperframe_imported_clips.sql`, add `hyperframe_revisions.imported_clip_id uuid references clips(id) on delete cascade`, a partial unique index on non-null `imported_clip_id`, and a check that an imported revision cannot contain source/render artifact keys or ready source/render statuses. Follow the existing migration style and privileges/RLS conventions.

  In `packages/db/src/schema.ts`, add the matching `importedClipId` field, partial unique index, foreign key, and check constraint to `hyperframeRevisions`. Do not alter `clips_hyperframe_origin_chk` or reuse `video_origin`.

- [x] **Step 4: Implement `promoteCandidateClip(...)` in `apps/web/lib/hyperframes/promotion.ts`**

  Reserve a distinct request operation, lock and owner-check a clipper-owned candidate clip, return any existing imported wrapper with `created: false`, or create a Hyperframes project, `hyperframe_projects` row, revision number 1, and finished request with `created: true` in one transaction. Insert the default `HyperframeDraft` with `baseRevisionId: null`, set `selected_revision_id`, leave `active_revision_id` null, and return the IDs plus the creation flag. On a concurrent unique conflict, re-read the existing imported revision and return it rather than leaking a database error.

- [x] **Step 5: Add migration contract coverage and run the tests**

  Run: `bunx vitest run apps/web/test/hyperframesPromotion.test.ts packages/db/test/migrationContract.test.ts`

  Expected: PASS, including the migration being discoverable and the parallel/idempotency cases.

- [x] **Step 6: Commit the persistence unit**

  ```bash
  git add packages/db/migrations/0030_hyperframe_imported_clips.sql packages/db/src/schema.ts apps/web/lib/hyperframes/promotion.ts apps/web/test/hyperframesPromotion.test.ts packages/db/test/migrationContract.test.ts
  git commit -m "promote candidate clips into hyperframes projects"
  ```

### Task 2: Add the protected API and candidate entry-point handoff

**Files:**
- Modify: `apps/web/lib/generation/access.ts`
- Modify: `apps/web/app/api/hyperframes/projects/[[...path]]/route.ts`
- Modify: `apps/web/lib/candidatePreviewClient.ts`
- Modify: `apps/web/components/CreateClipButton.tsx`
- Modify: `apps/web/components/CandidatePreviewModal.tsx`
- Modify: `apps/web/test/hyperframesRoutes.test.ts`
- Modify or create: `apps/web/test/candidatePromotionClient.test.ts`
- Modify: `apps/web/test/CandidatePreviewModal.test.tsx`

**Interfaces:**
- Consumes: `promoteCandidateClip(...)` from Task 1 and `editorHref(projectId, revisionId)`.
- Produces: `promoteCandidateClip(clipId: string, signal?: AbortSignal): Promise<{ projectId: string; revisionId: string; clipId: string }>` in the client helper; `POST /api/hyperframes/projects/promote-candidate` accepting `{ clipId, requestKey }` and returning 201 when the domain result has `created: true`, otherwise 200.

- [x] **Step 1: Write failing route/client/UI tests**

  Add assertions that:
  - `POST /api/hyperframes/projects/promote-candidate` calls the domain operation and returns 201 for a new result;
  - the access layer permits the route for `tier.access && tier.manual` when generation is disabled and rejects it when manual access is paused;
  - `CreateClipButton` and `CandidatePreviewModal` call promotion after `createPreviewClip` and navigate to `editorHref(projectId, revisionId)`, never `editorClipHref(clipId)`;
  - a promotion error leaves the button recoverable and does not lose the candidate clip.

- [x] **Step 2: Run the focused tests and verify they fail**

  Run: `bunx vitest run apps/web/test/hyperframesRoutes.test.ts apps/web/test/candidatePromotionClient.test.ts apps/web/test/CandidatePreviewModal.test.tsx`

  Expected: FAIL because the route branch, client helper, and new navigation do not exist.

- [x] **Step 3: Update authorization and API routing**

  In `editorAccess`, recognize the `promote-candidate` POST action as a manual editing action (`tier.access && tier.manual`) and do not call `requireGenerationEnabled`. In the Hyperframes catch-all POST route, parse `{ clipId, requestKey }`, call `promoteCandidateClip`, return 201 for a newly created wrapper and 200 when the request/unique-link lookup returns an existing wrapper, and preserve `hyperframeRoute` origin/auth/error handling.

- [x] **Step 4: Implement the shared client helper and both handoffs**

  Add the client helper with an abortable fetch, `crypto.randomUUID()` request key, response validation, and the existing error-message convention. After `createPreviewClip` succeeds, both components call the helper and assign/push `editorHref(result.projectId, result.revisionId)`. Keep the busy state active across both requests.

- [x] **Step 5: Run focused tests and verify they pass**

  Run the command from Step 2. Expected: PASS, including generation-disabled/manual-enabled access and both candidate UI entry points.

- [x] **Step 6: Commit the API handoff**

  ```bash
  git add apps/web/lib/generation/access.ts apps/web/app/api/hyperframes/projects/[[...path]]/route.ts apps/web/lib/candidatePreviewClient.ts apps/web/components/CreateClipButton.tsx apps/web/components/CandidatePreviewModal.tsx apps/web/test/hyperframesRoutes.test.ts apps/web/test/candidatePromotionClient.test.ts apps/web/test/CandidatePreviewModal.test.tsx
  git commit -m "route candidate editing through hyperframes promotion"
  ```

### Task 3: Expose linked clips and mount the full HyperframeEditor shell

**Files:**
- Modify: `apps/web/lib/hyperframes/types.ts`
- Modify: `apps/web/lib/hyperframes/projects.ts`
- Modify: `apps/web/components/hyperframes/HyperframeEditor.tsx`
- Modify: `apps/web/components/hyperframes/EditorPromptPanel.tsx`
- Modify: `apps/web/test/hyperframesProjects.test.ts`
- Modify: `apps/web/test/HyperframeEditor.test.tsx`

**Interfaces:**
- Consumes: `hyperframe_revisions.imported_clip_id` and `promoteCandidateClip` result from Task 1; existing `useHyperframeProject` and `ClipEditor` props.
- Produces: `HyperframeRevisionDto.clipKind: 'candidate' | 'generated' | null`; candidate-linked revisions render `ClipEditor` with the existing prompt panel while retaining `/editor?project=...&revision=...`.

- [x] **Step 1: Write failing DTO/editor tests**

  Add tests that:
  - `getHyperframeProject` returns `clipId` and `clipKind='candidate'` for an imported revision, with pending statuses and no worker progress;
  - generated origin revisions return `clipKind='generated'` and keep their current DTO behavior;
  - a candidate-linked target mounts `ClipEditor` with `promptPanel`, does not call `POST .../timeline`, and does not replace the URL with `/clips/<id>`;
  - pending, ready, and failed candidate segment payloads remain owned by `ClipEditor`;
  - `EditorPromptPanel` does not offer Retry generation or Render MP4 for the imported wrapper merely because its statuses are pending, and generation-disabled state disables only generation actions.

- [x] **Step 2: Run focused tests and verify they fail**

  Run: `bunx vitest run apps/web/test/hyperframesProjects.test.ts apps/web/test/HyperframeEditor.test.tsx`

  Expected: FAIL because the DTO discriminator and candidate branch do not exist.

- [x] **Step 3: Extend the DTO and project query**

  Add `clipKind` to `HyperframeRevisionDto`. In `getHyperframeProject`, join the existing origin clip and the imported clip link with owner-safe conditions, return the imported candidate as `clipKind='candidate'`, origin clips as `clipKind='generated'`, and keep artifact URLs null for the imported pending revision.

- [x] **Step 4: Add the candidate-linked branch in `HyperframeEditor`**

  Before the existing ready/non-layered `openTimeline` effect, detect `target.clipKind === 'candidate' && target.clipId`. Set `clipId` directly, keep the project/revision history address, and render the existing `ClipEditor` with `EditorPromptPanel`. Do not invoke `state.openTimeline`, require a ready Hyperframes asset, or mark the imported revision ready. Keep generated non-layered and layered branches unchanged.

- [x] **Step 5: Adjust prompt status copy/actions**

  Make the prompt panel distinguish the imported candidate wrapper from a worker-generated pending revision. Suppress generation/render retry controls for the imported candidate only; preserve normal generation-disabled messaging and all generated-revision controls.

- [x] **Step 6: Run focused tests and verify they pass**

  Run the command from Step 2. Expected: PASS, including no timeline POST and stable project URL behavior.

- [x] **Step 7: Commit the editor-shell unit**

  ```bash
  git add apps/web/lib/hyperframes/types.ts apps/web/lib/hyperframes/projects.ts apps/web/components/hyperframes/HyperframeEditor.tsx apps/web/components/hyperframes/EditorPromptPanel.tsx apps/web/test/hyperframesProjects.test.ts apps/web/test/HyperframeEditor.test.tsx
  git commit -m "open promoted candidates in the hyperframes shell"
  ```

### Task 4: Canonicalize old links and deduplicate History

**Files:**
- Modify: `apps/web/app/editor/page.tsx`
- Modify: `apps/web/app/clips/[id]/page.tsx`
- Modify: `apps/web/lib/hyperframes/promotion.ts`
- Modify: `apps/web/lib/historyQueries.ts`
- Modify: `apps/web/test/history.test.ts`
- Modify or create: `apps/web/test/editorRoute.test.ts`

**Interfaces:**
- Consumes: Task 1's imported-clip lookup and Task 3's canonical `editorHref`/DTO behavior.
- Produces: old candidate clip links redirect to the promoted `/editor?project=...&revision=...` address when a wrapper exists; History emits one canonical editor row for promoted candidates.

- [x] **Step 1: Write failing routing/history tests**

  Add tests that:
  - `/editor?clip=<promotedCandidate>` redirects to the canonical project/revision URL after auth and manual-access checks;
  - `/clips/<promotedCandidate>` redirects to the same URL without allowing cross-owner access;
  - unpromoted clip links still render the legacy candidate editor;
  - History excludes a candidate `clip` row when `hyperframe_revisions.imported_clip_id` exists;
  - the Hyperframes `editor` row uses the imported revision and includes the latest of project/revision/candidate-clip edit activity;
  - a promoted candidate appears once, while an unpromoted candidate still appears as a clip entry.

- [x] **Step 2: Run focused tests and verify they fail**

  Run: `bunx vitest run apps/web/test/history.test.ts apps/web/test/editorRoute.test.ts`

  Expected: FAIL because canonical redirects and deduplication are not implemented.

- [x] **Step 3: Add owner-safe promotion lookup and route redirects**

  Add a helper such as `findCandidatePromotion(sql: Sql, userId: string, clipId: string): Promise<{ projectId: string; revisionId: string } | null>`. After the existing authentication/tier checks, use it in both old routes to redirect promoted candidates with `editorHref`; leave unpromoted candidates on the current `ClipEditor` path.

- [x] **Step 4: Update History SQL and DTO mapping**

  Exclude candidate clip rows whose clip has an imported revision. Make the Hyperframes editor activity timestamp include the linked candidate clip's `updated_at`, and select the imported revision as the canonical revision when it is the project's active/selected revision. Preserve existing generated/layered history rows and cursor ordering.

- [x] **Step 5: Run focused tests and verify they pass**

  Run the command from Step 2. Expected: PASS, including no redirect loop and no duplicate history item.

- [x] **Step 6: Commit canonical routing/history**

  ```bash
  git add apps/web/app/editor/page.tsx apps/web/app/clips/[id]/page.tsx apps/web/lib/hyperframes/promotion.ts apps/web/lib/historyQueries.ts apps/web/test/history.test.ts apps/web/test/editorRoute.test.ts
  git commit -m "canonicalize promoted candidate editor links"
  ```

### Task 5: Full verification and regression coverage

**Files:**
- Modify only tests or fixtures if a regression is found; do not broaden the feature beyond the spec.

**Interfaces:**
- Consumes: all previous task interfaces and the approved design document.
- Produces: verified migration, type-safe web build, passing focused tests, and documented manual acceptance evidence.

- [x] **Step 1: Run all feature-focused tests**

  Run:
  ```bash
  bunx vitest run \
    apps/web/test/hyperframesPromotion.test.ts \
    apps/web/test/hyperframesRoutes.test.ts \
    apps/web/test/candidatePromotionClient.test.ts \
    apps/web/test/CandidatePreviewModal.test.tsx \
    apps/web/test/hyperframesProjects.test.ts \
    apps/web/test/HyperframeEditor.test.tsx \
    apps/web/test/history.test.ts \
    apps/web/test/editorRoute.test.ts \
    apps/web/test/clips.test.ts \
    apps/web/test/hyperframesTimeline.test.ts
  ```

  Expected: PASS with no existing candidate or generated Hyperframes regression.

- [x] **Step 2: Run typecheck and build**

  Run: `bun run typecheck` and `bun run build`

  Expected: PASS for the web app and all workspace packages.

- [x] **Step 3: Run database migration/schema verification**

  Run the repository's migration verification command used by CI (including `packages/db/test/migrationContract.test.ts` and schema tests). Expected: migration `0030_hyperframe_imported_clips.sql` applies cleanly to a fresh database and upgrades an existing database without dropping candidate or Hyperframes data.

- [x] **Step 4: Perform manual acceptance**

  Verify: new candidate promotion, repeated/two-tab promotion, pending and failed segment states, generation-disabled/manual-enabled access, timeline edits and scene placements after reload, prompt submission into a later generated revision, layered revision behavior, canonical old-link redirects, History deduplication, and cross-owner rejection.

- [x] **Step 5: Review the final diff and commit verification fixes**

  Run: `git diff --check` and `git status --short`. Resolve any test/format issues, then commit only necessary verification fixes with a focused message.
