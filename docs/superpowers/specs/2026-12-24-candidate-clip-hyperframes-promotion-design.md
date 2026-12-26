# Promote candidate clips into the Hyperframes editor

December 24, 2026 · Design approved

## Intent

When a user chooses **Edit klip** from an analyzed candidate, open the same Hyperframes editor experience used by **Buka Editor** instead of opening the legacy clip-only route. The candidate's existing timeline remains the primary video and keeps its current edits, while the Hyperframes project shell supplies the prompt composer, revision history, generation/retry state, autosave, saved-video access, styles/starters, and the existing editor recovery behavior.

The canonical destination after promotion is:

```text
/editor?project=<hyperframes-project-id>&revision=<imported-revision-id>
```

A reload must remain on that project/revision address and reopen the same shell. It must not silently fall back to `/clips/<clip-id>`.

## Goals

- Make **Edit klip** and **Lanjutkan edit** promote/reuse a candidate clip and then open `HyperframeEditor`.
- Preserve the candidate clip's existing edit spec, edit version, scene placements, transcript timing, pending segment job, and local autosave/recovery behavior.
- Make promotion transactional and idempotent: repeated clicks, refreshes, retries, and two tabs produce one Hyperframes wrapper and one imported revision for the candidate.
- Keep candidate media preparation independent. A pending `fetch_segments` job remains pending; the promoted editor can render the candidate `ClipEditor`'s preparing/failed/ready states while the Hyperframes shell stays available.
- Allow the existing Hyperframes prompt/revision workflow to create later generated revisions in the promoted project.
- Preserve owner checks and the current tier/access rules.
- Keep old candidate clip links functional, with the promoted project/revision becoming the canonical editor destination once it exists.
- Allow promotion when the user can access and manually edit clips (`tier.access && tier.manual`) even if Hyperframes generation is disabled or unavailable; generation controls remain disabled in that state.
- Show one canonical History entry for a promoted candidate instead of a duplicate candidate-clip row plus Hyperframes-project row. Unpromoted candidates keep the existing clip entry.

## Non-goals and anti-goals

- Do not convert candidate footage into a Hyperframes generated MP4, poster, or permanent `media_assets(source='hyperframes')` asset merely to enter the editor.
- Do not mark the imported revision `source_status='ready'` or `render_status='ready'`; those statuses require artifacts enforced by the database checks and would misrepresent the candidate's state.
- Do not put candidate video into a `Composition`/`LayerBoard` video layer. The current composition model and browser layer export support image, text, shape, effect, action, motion, and sound layers, not video. The candidate remains the primary video in the regular `ClipEditor` timeline.
- Do not duplicate `ClipEditor`'s timeline, autosave, scene-placement, or export implementation inside Hyperframes.
- Do not change candidate preview rendering, segment caching, worker retry policy, or Hyperframes generation semantics beyond the promotion handoff.
- Do not make a failed promotion delete the user's existing candidate clip or its segment job.

## Current architecture and constraints

- `/editor?clip=<clipId>` currently validates a clipper-owned candidate clip and renders `ClipEditor` directly.
- `/editor?project=<projectId>&revision=<revisionId>` loads a Hyperframes project and renders `HyperframeEditor`.
- `HyperframeEditor` already passes `EditorPromptPanel` into `ClipEditor` for a ready, non-layered Hyperframes revision. The new path reuses that composition, but the imported candidate must bypass the existing `openHyperframeTimeline` requirement for a ready Hyperframes media asset.
- `openHyperframeTimeline` creates clips with `origin_revision_id` and cannot be used for a candidate clip because the database explicitly forbids a clip from having both `candidate_id` and Hyperframes origin fields.
- Candidate segments are stored in `media_segments` with a seven-day cache TTL. Candidate delivery already resolves the current segment and polls while `fetch_segments` runs; promotion must not depend on a permanent copied video.
- Candidate `ClipEditor` creates/updates a candidate media asset with `source='candidate'`, keeps the same-origin `/api/clips/<id>/segment` URL, and loads transcript words only after the segment is ready.
- Hyperframes revision rows require artifact-backed readiness. An imported wrapper therefore has a non-ready source/render status and a separate linked-clip mode.
- `hyperframe_projects.active_revision_id` means a generation/render is in flight. The imported wrapper must be selected but not active, so it does not block a new prompt submission.

## Approaches considered

| Approach | Shape | Tradeoff | Decision |
| --- | --- | --- | --- |
| Promote into a Hyperframes project/revision wrapper | Create an owned Hyperframes project and an imported revision linked to the existing candidate clip; render `HyperframeEditor` with the linked candidate in its regular timeline. | Requires a small schema/API/route change and a special linked-clip handoff, but reuses the existing project, prompt, revision, recovery, and editor components. | **Chosen** |
| Add a clip-backed mode directly inside `HyperframeEditor` without a project/revision | Keep `/editor?clip=...` and synthesize project state in the client. | Avoids a migration but duplicates persistence, ownership, history, and recovery semantics; no durable Hyperframes project to reopen. | Rejected |
| Extend `ClipEditor` until it imitates `HyperframeEditor` | Add prompt, revision, starter, and saved-video features to the existing clip page. | Duplicates the Hyperframes controller and creates two divergent editor implementations. | Rejected |

The chosen approach is the only one that makes the promoted candidate a durable member of the same project/revision navigation model without claiming unsupported video-layer behavior.

## Product experience

### Entry from candidate results

Both `CreateClipButton` and `CandidatePreviewModal` use the same client operation:

```text
POST /api/clips                         (existing: create/reuse candidate clip)
POST /api/hyperframes/projects/promote-candidate
  { clipId, requestKey }                (new: create/reuse wrapper)
→ { projectId, revisionId, clipId }
→ /editor?project=<projectId>&revision=<revisionId>
```

The existing candidate creation call remains idempotent. Promotion has its own request key and is independently retryable. If promotion fails after candidate creation, the user keeps the candidate clip and can retry the promotion without creating another clip or wrapper.

The button stays busy through both operations and reports a recoverable error. It must not route to the legacy `/editor?clip=` address on success.

### Access and capability gates

Promotion is an editing operation, so it uses the existing clip-editor access gates: `tier.access && tier.manual`. It does not require `tier.generate` and does not fail solely because `HYPERFRAMES_ENABLED` is false. In that case the project shell and candidate timeline open normally, while the prompt's generation actions remain disabled using the existing Hyperframes capability state. This keeps source editing available without pretending that generation is available.

### Promoted editor

At the canonical project/revision URL, the page loads the normal `HyperframeProjectDto` and renders `HyperframeEditor`. The imported revision is identified explicitly as a candidate-linked revision. `HyperframeEditor` then:

1. mounts the normal `useHyperframeProject` controller and `EditorPromptPanel`;
2. recognizes the imported revision's linked candidate clip;
3. sets the linked clip as the active timeline without calling `openHyperframeTimeline`;
4. keeps the project/revision URL intact instead of replacing it with `/clips/<id>`;
5. renders the existing `ClipEditor` with the prompt panel injected.

The user sees the same Hyperframes prompt/history shell and the same candidate timeline editor. If the segment is still pending, the timeline shows the existing preparing state and continues polling. If it fails, the existing retry/failure UI remains responsible for the source segment. If it is ready, playback, captions, scene placements, autosave, and browser export work through the existing candidate clip implementation.

Text-level layout:

```text
┌──────────────────────────────────────────────────────────────┐
│ Editor · Candidate title                         [Export]     │
├───────────────────────────────┬──────────────────────────────┤
│ Candidate video preview       │ Hyperframes · Buat versi baru│
│                               │ prompt / style / starters    │
│                               │ revision history             │
├───────────────────────────────┴──────────────────────────────┤
│ Candidate clip timeline, captions, scene placements, assets  │
└──────────────────────────────────────────────────────────────┘
```

This is intentionally not a LayerBoard video composition. If the user later generates a layered Hyperframes revision, the existing revision callback navigates to that layered revision and the existing `LayerBoard` behavior applies. The imported candidate itself remains a regular primary-video timeline.

### Later Hyperframes revisions

The promoted project starts with the imported revision selected and no active worker. The imported revision's draft is the normal validated Hyperframes draft shape with `baseRevisionId: null`; it is a navigation/source wrapper, not a generation result.

When the user submits a prompt, the existing `submitHyperframeRevision` flow creates a normal generated revision and marks it active. Existing worker progress, retry, revision history, and generation allowance rules remain unchanged. When a generated non-layered revision is ready, `HyperframeEditor` uses the existing `openHyperframeTimeline` flow and opens its generated clip. When a generated layered revision is selected, the existing LayerBoard path is used. The original candidate clip and its edits remain intact and are not overwritten by a generated revision.

The imported revision is not a valid `baseRevisionId` for generation because it has no Hyperframes source artifact. The builder may expose it as the selected starting context but must keep the existing validation rule that only validated Hyperframes revisions can be generation bases. This prevents a candidate MP4 from being silently passed to the Hyperframes composition generator as if it were a generated source document.

## Data model

Add an explicit, nullable link from a Hyperframes revision to the candidate clip it wraps. The preferred shape is a new `hyperframe_revisions.imported_clip_id` column:

- nullable UUID referencing `clips.id`;
- partial unique index so one candidate clip can have at most one imported revision;
- only promotion code may set it;
- application validation requires the linked clip to be owned by the same user through its clipper project and to have `candidate_id is not null`;
- imported revisions cannot also carry `source_key`, `source_hash`, `poster_key`, `video_key`, or Hyperframes media assets;
- the existing `clips_hyperframe_origin_chk` remains unchanged because the candidate clip itself keeps `candidate_id` and never receives `origin_revision_id`.

The exact column/index names may follow repository conventions, but the relationship must be durable and directly queryable. Do not overload `video_origin`: that column participates in generation allowance lineage and has different semantics.

Extend the revision DTO with an explicit discriminator, for example:

```ts
clipId: string | null
clipKind: 'candidate' | 'generated' | null
```

`clipKind='candidate'` is returned only for an imported revision. Existing origin-revision/origin-export clips return `clipKind='generated'`; other revisions return `null`. Keeping the discriminator explicit prevents a generated clip's `clipId` from accidentally taking the pending candidate branch.

`getHyperframeProject` must join both existing Hyperframes-origin clips and the new imported clip link, while preserving owner scoping. The imported revision should be returned with:

- `sourceStatus: 'pending'`;
- `renderStatus: 'pending'`;
- `posterUrl: null`, `videoUrl: null`, `downloadUrl: null`;
- `clipId: <candidate clip id>`;
- `clipKind: 'candidate'`;
- `layered: false`/omitted;
- no worker progress or generation error unless the linked candidate clip itself reports its own state through `ClipEditor`.

The imported revision's `input` is a valid `HyperframeDraft` snapshot with no candidate asset IDs and `baseRevisionId: null`. Its prompt may be empty and its output may use `DEFAULT_DRAFT`; the candidate title supplies the Hyperframes project title. The existing draft version starts at zero.

## Promotion operation

Add a server-side operation, exposed through the Hyperframes API route, with this contract:

```ts
promoteCandidateClip(
  sql: Sql,
  userId: string,
  clipId: string,
  requestKey: string,
): Promise<{ projectId: string; revisionId: string; clipId: string }>
```

The operation runs in one transaction:

1. Validate UUIDs and request-key format using existing Hyperframes request helpers.
2. Reserve the request with a distinct operation name and payload containing `clipId`.
3. If the request already has a result, return that result after owner validation.
4. Lock and validate the candidate clip: it must exist, belong to the authenticated user through a `clipper` project, have a non-null `candidate_id`, and not be a generated Hyperframes clip.
5. Look up an existing imported revision for that clip. If found, return its Hyperframes project/revision/clip identifiers; do not create duplicates.
6. Otherwise create a new `projects(kind='hyperframes')` row and `hyperframe_projects` row, using the candidate title as the project title and an empty/default draft.
7. Insert revision number 1 with `imported_clip_id=clipId`, `source_status='pending'`, `render_status='pending'`, no generation job, no source/render artifacts, and the default draft snapshot.
8. Set `selected_revision_id` to the imported revision and leave `active_revision_id` null.
9. Finish the request with the complete result and commit.

The operation must also be safe if two requests use different request keys concurrently. Locking and the partial unique index must cause one wrapper to win; the loser re-reads and returns the existing wrapper rather than surfacing a uniqueness error. If a transaction fails before completion, a subsequent request may cleanly retry. No R2 copy or segment pin is required for this promotion because the candidate `ClipEditor` continues to use the candidate segment route and its existing TTL/retry behavior.

## Routing and editor state changes

- Add a promotion route branch to the existing Hyperframes project API or a narrowly scoped companion route. It must use the same `hyperframeRoute` authentication/error boundary and return 201 for a new wrapper, 200 for an existing idempotent result, and the repository's existing error shape for owner/not-found/conflict cases.
- Add a shared client helper for promotion so `CreateClipButton` and `CandidatePreviewModal` cannot diverge.
- Change both candidate edit entry points to call promotion and navigate with `editorHref(projectId, revisionId)`.
- Keep `/editor?clip=<clipId>` accepted for old bookmarks during migration. It may continue to render the legacy `ClipEditor`, but new Edit/Lanjutkan actions must not produce that address.
- Update `/clips/<id>` handling so an already-promoted candidate can resolve to its canonical project/revision editor when practical. If the route remains a legacy fallback, it must still render the same candidate clip safely and must not delete or mutate the promotion.
- Update History so a candidate clip with an imported Hyperframes revision is represented by the canonical Hyperframes project entry only. Its activity timestamp should include the latest candidate edit activity so editing the promoted timeline keeps the entry discoverable. Existing old `/editor?clip=` and `/clips/<id>` links remain functional; unpromoted candidates continue to use the current candidate-clip entry.
- Update `HyperframeEditor`'s open-target effect to branch before the existing ready/non-layered `openTimeline` path:
  - candidate-linked revision: set the linked clip ID and keep the project/revision URL;
  - generated non-layered ready revision: retain existing `openTimeline` behavior and current `/clips/<id>` in-app handoff only where that behavior is intentionally used;
  - layered revision: retain existing LayerBoard behavior.
- Ensure the candidate branch is stable on first render, refresh, reconnect, and second tab. It must not call `/timeline` and must not report “Render this revision before opening it.”
- Keep `EditorPromptPanel` enabled for the candidate branch, but make status text distinguish the imported source wrapper from a worker-generated revision. Do not show Retry generation or Render MP4 actions for the imported revision merely because its statuses are pending.
- Keep `useHyperframeProject.canOpenTarget` semantics for generation submissions. The imported revision is not an outstanding submission and must not suppress the prompt or block a new generation.

## Ownership, access, and cleanup

- Promotion checks the authenticated user's ownership of the candidate clip, candidate, and clipper project inside the transaction. A UUID alone never grants access.
- The Hyperframes project created by promotion is owned by the same user and has `kind='hyperframes'`, so existing project APIs and RLS/operator binding apply.
- Every project/revision lookup must ensure the imported clip belongs to the same user. Cross-owner joins must return not-found, not a partial project.
- Promotion authorization must be checked before any project or revision is created: require `tier.access && tier.manual` at the route boundary or its equivalent existing access helper. Generation availability is evaluated separately by the existing prompt/generation controls.
- Deleting the candidate clip should not leave an editor that claims the source still exists. Choose the existing repository deletion policy; the imported revision should become unavailable or the wrapper should be cleaned up by the same cascade/cleanup path. Do not silently reassign it to another clip.
- Do not copy or extend segment-cache TTL as part of promotion. If a future feature needs a permanent Hyperframes video asset, that is a separate source-retention/render design.

## Failure and recovery behavior

- Candidate creation succeeds but promotion fails: show a retryable “editor could not be opened” error; the next click reuses the candidate clip and retries promotion.
- Promotion succeeds but navigation fails: the client can retry promotion; the same request/result or unique imported-clip index returns the same project/revision.
- Candidate segment is pending: open the full shell and let `ClipEditor` show its existing preparing state. Prompt draft saving and Hyperframes project refresh must continue to work.
- Candidate segment fails or expires: use the existing candidate retry/source error path. Promotion does not turn that into a Hyperframes generation failure.
- Hyperframes prompt submission fails: use existing request recovery, draft conflict, worker retry, and generation error behavior. It must not affect the original candidate clip.
- A browser refresh at any point must restore the project/revision URL and the same linked candidate clip, not create another wrapper.

## Testing and acceptance

### Unit and integration tests

- Promotion creates exactly one Hyperframes project, one `hyperframe_projects` row, and one imported revision for an owned candidate clip.
- Repeating promotion with the same request key returns the same result without inserts.
- Parallel promotion with different request keys returns the same project/revision and leaves one imported revision due to the unique link.
- A different user's candidate clip returns not-found and creates nothing.
- A generated clip or a clip with no candidate origin is rejected.
- `getHyperframeProject` returns `clipKind='candidate'` and the linked clip for the imported revision, while existing generated revisions retain their existing `clipId` behavior.
- The imported revision remains pending with no source/render artifact fields and does not create a worker job.
- Candidate edit entry points call promotion and navigate to `/editor?project=...&revision=...`.
- Promotion is allowed with generation disabled when manual editing access is allowed; the prompt is visible but its generation action is disabled.
- History hides the duplicate candidate-clip row after promotion and exposes the canonical Hyperframes project entry; an unpromoted candidate remains a candidate-clip row.
- `HyperframeEditor` opens the linked candidate `ClipEditor` without calling the Hyperframes timeline endpoint, keeps the project/revision address, and still opens the normal prompt panel.
- Pending, ready, and failed candidate segments remain represented by the existing candidate editor states.
- Candidate edit specs, scene placements, edit-version conflicts, captions, autosave recovery, and browser export remain unchanged after promotion.
- A prompt submission from the promoted project creates a normal Hyperframes revision; generation/retry/revision-history behavior remains covered by existing tests.
- A ready generated revision still opens through `openHyperframeTimeline`; a layered generated revision still opens `LayerBoard`.
- Direct old `/editor?clip=` and `/clips/<id>` links remain ownership-safe during migration.

### Manual acceptance

1. From a candidate result with no clip, click **Edit klip**. Verify one promotion request, the `/editor?project=...&revision=...` address, the Hyperframes prompt/history panel, and the candidate timeline.
2. Click **Lanjutkan edit** repeatedly and in two tabs. Verify one project/revision and preserved timeline edits.
3. Repeat while the candidate segment is pending. Verify the prompt shell is usable while the video area says it is preparing, then becomes playable without navigating away.
4. Force a source failure and retry it. Verify the error is presented as candidate media preparation, not Hyperframes generation.
5. Add a local timeline edit and scene placement, reload the project URL, and verify the edit and placement remain.
6. Submit a Hyperframes prompt from the promoted shell. Verify the normal revision appears, worker progress/retry behavior is unchanged, and the original candidate clip is still available in its own history.
7. Verify a generated non-layered revision follows the existing generated timeline path and a layered revision follows LayerBoard. Verify the imported candidate is never presented as a video layer.
8. Test cross-account candidate/project/revision IDs, expired/failed segments, network retry, and a promotion transaction failure.

## Builder decisions left open

The builder may choose exact migration names, SQL index syntax, DTO discriminator spelling, route file split, and test fixtures as long as the behavior and invariants above hold. The builder must not broaden the scope to video layers, permanent candidate-media copying, or a second editor implementation without a new design review.
