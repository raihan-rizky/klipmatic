# Klipmatic editor reliability and generation speed

December 17, 2026 · Design for approval

## Goal

Get an editable layer onto the timeline sooner, then make the rest of generation and saving recoverable. Users can edit ready layers while others generate, prompt a single layer, or take over a pending layer manually. An interrupted request, reload, or upload should preserve work that already succeeded.

This design covers the HyperFrames timeline, layer generation, autosave, and browser MP4 recovery. The existing timeline controls and style workflow are the entry points. Encoding starts with an explicit **Render MP4**, **Render ready layers**, or **Retry render** action and runs in the browser. **Retry save** uploads an MP4 the browser has already encoded. The server stores and verifies uploaded video.

## Live evidence

The December 17 production sample covers three full-scene runs with eight generated layers each. The worker milestones show where the time went.

| Milestone | Observed time |
| --- | ---: |
| Queued to worker claim | 0.19–1.31 s |
| Dispatch to first accepted content | 45.27–79.48 s |
| Dispatch to first editable layer | 53.39–84.70 s |
| Dispatch to completion | 63.36–95.86 s |

Each run took roughly 10–11 seconds to finish after it published the first editable layer. The first accepted content is a worker validation milestone. The current telemetry cannot distinguish provider response startup from the time needed to receive and validate a complete first record. This small sample makes the period before the first accepted record the best place to investigate.

Successful prompts to change one layer took 8.44–11.13 seconds and successful prompts to add one took 12.02–13.37 seconds. Earlier add attempts returned pixel coordinates for fractional geometry. The scoped prompt fix at `49db64c` passed the live retry and gives the benchmark a working baseline.

The live *Why Ice Floats* run started with eight AI layers and ended with 48 editable layers after scoped prompts and timeline edits. Its portrait MP4 has 900 frames at 30 fps. A user-triggered browser export produced one saved video, verified against the downloaded file, with zero server render jobs. The main staging browser fixture currently renders 300 frames.

## Approaches

1. **Improve generation only.** Measure the existing route, tune reasoning effort, and isolate invalid layer records. This directly addresses the long generation wait. Edits and encoded video would still depend on the current tab after an interruption.
2. **Improve editor recovery only.** Persist edits and encoded MP4s across reloads and make recovery visible in the timeline. This preserves work after a failure. It leaves the initial AI wait in place.
3. **End-to-end recovery with a generation benchmark. Selected.** Qualify faster settings on the current route and protect the checkpoints for ready layers, local edits, and browser exports. The generation changes and recovery changes can be exercised independently before the full staging check.

## Generation speed

Klipmatic currently sends `reasoning_effort: max` for every streamed layer request through 9Router's `cx/gpt-6-luna` route. Start with `medium` for full scenes and `low` for scoped add and change requests. OpenAI documents both settings for the underlying model. Verify the deployed adapter's request translation and stream behavior. Where the adapter exposes effective settings or token usage, record them alongside the requested configuration. [GPT-6 Luna model reference](https://developers.openai.com/api/docs/models/gpt-6-luna).

- Reuse the existing worker and incremental NDJSON contract. Add independent server-side effort settings for scene, add, and change modes, with `max` as the initial default and rollback setting. Keep the initial comparisons on the same model, route, prompts, and output budget. A candidate that the route rejects stays disabled.
- Keep the existing dispatch, accepted-content, and first-ready milestones. Add the time of the first nonblank visible provider text, and explicitly distinguish an accepted plan from the first accepted layer. For preset and scoped runs with predefined slots, measure directly to the first accepted result. Capture the first usable AI result in the browser so polling lag is visible. For freeform and preset scenes, count the first newly generated editable row. For an add request, count the new ready row. For a change request, count the applied edit or the visible suggestion. Record timestamps and diagnostic counts, separating final completion and failure outcomes. Limit telemetry to timestamps, configuration labels, numeric counts, and outcome codes.
- Run at least 30 matched pairs per mode across representative fixtures. Cover freeform and preset scenes, scenes with owned media, and scoped requests for text, geometry, timing, and effects as applicable. Alternate the order of baseline and candidate runs at the same concurrency. Compare median and p95 for submit to first editable row and submit to completion. Report failures and retry time alongside successful-run timings. Record token usage when available. [OpenAI latency optimization guide](https://developers.openai.com/api/docs/guides/latency-optimization).
- The proposed target is at least a 20% improvement in median time to the first editable scene layer and a 15% improvement in median scoped completion. Qualify each mode independently. Require p95 for first usable result and completion at or below the matched baseline, invalid and retried attempt counts at or below baseline, and a passing blind review on each fixture that passed at baseline. Assess prompt fidelity, readable layout, visual completeness, timing, asset ownership, effect targets, and preservation of untouched layer fields against the same fixture requirements. Extend the sample for an inconclusive tail comparison. Use `max` for any mode that misses a target.
- If the timings show substantial prompt processing, test a compact scene prompt as a separate experiment. Keep stable instructions first when useful and check observed cache hits before attributing a speed gain to caching. Structured Outputs is a follow-up experiment if the adapter exposes it and can still publish complete validated layers independently. Both experiments need to preserve the existing layer validation and publishing behavior. [OpenAI prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching), [OpenAI Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs?api-mode=chat).

## Progress and stream recovery

Track meaningful milestones in the existing generation strip and layer rows. Before the first visible output, show **Waiting for AI** and elapsed time. Once visible output arrives, show **Receiving AI response** until there are accepted results to display. After an accepted scene plan, show pending rows and the actual ready count. Each valid layer becomes editable on its own timeline row as soon as the worker publishes it. Keep the last confirmed state visible during **Reconnecting** and recover progress from the server on return.

Show the time since the last meaningful update while the run is waiting. Use **Taking longer than usual** when an applicable estimate has passed. Derive ETA ranges from comparable runs with the same mode and generation configuration. Show elapsed time and observed status when the sample is too sparse. Stream heartbeats and incomplete chunks do not increment the progress count or reset the time since the last accepted layer.

After a valid plan or with predefined slots, quarantine malformed or invalid individual records and continue reading the bounded stream. Attribute a failed record only when it identifies a known unfinished slot. A later valid record can fill the same slot. An unattributed record leaves unresolved slots pending until the run ends. Missing or invalid initial plans, lease loss, transport failures, and stream bounds keep their existing run-level error behavior. Isolate provider validation from checkpoint writes so a rejected record cannot undo a committed layer or hide a database failure. Keep existing rules for prepared effects, manual takeover, removal, and prompts superseded by a newer request.

At the end of the run, unresolved required slots stay on the timeline with **Needs attention**. Count user-settled or deliberately skipped slots in the final state so a finished timeline does not show a repair action for them. **Retry unfinished layers** uses the existing scene retry path to request only unresolved slots. A scoped prompt's **Retry** stays with its layer. Before a scene accepts its first plan, retry the original request. Retry and reconnect preserve ready and manually settled layers, existing IDs and order, and pending effect dependencies.

## Recover interrupted edits

Use IndexedDB to store unacknowledged changes, keyed by the verified owner, project, revision, and local draft. Reuse the existing layer delta and versioned PATCH. Store the base version and the before values needed to recognize an already applied update or rebase the draft. Retain the in-flight save attempt until it is acknowledged or reconciled. Journal changes as the user edits, ahead of network autosave. Mark **Saved on this device** only after the transaction commits. Acknowledge edits by their local sequence so an older save cannot clear a newer change.

On the next authorized editor load, reconcile with the latest server document. Treat an edit already present on the server as acknowledged, including when the save response was lost. Apply recovered edits when their original fields are still current. For additions, deletions, reorders, group changes, and coupled timing fields, verify the relevant entities and ordering together. Preserve layers that arrived during generation. Submit the rebased changes with the latest expected edit version and reconcile again if another save wins the race.

Keep a draft with any overlapping edit intact for **Review recovered edits** or **Save as new version**. Review shows the safe changes and the conflicting layer, field, or structural change with both the current and recovered values. Apply the reviewed choices together against the current edit version. Each editing tab has a distinct draft identity. If several abandoned drafts can be recovered for a revision, let the owner choose one before applying any of them. Keep the other drafts available and recheck them against the current document when selected. Clear a draft on acknowledgement, a successful new version, or explicit discard. If browser storage is unavailable, keep the current in-memory editing and autosave flow and show that reload recovery is unavailable. [MDN on storage quotas and eviction](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria).

## Recover a completed browser export

After encoding and before upload, persist the MP4 Blob and its metadata against the immutable, owner-scoped export ID and revision. Keep the byte count and SHA-256 with the record. Existing browser storage limits and the current export size cap apply. If the browser cannot store the file, keep the in-tab download and save actions available and say that closing the tab can lose the copy. [MDN on storage quotas and eviction](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria).

After reload, show **Retry save** and **Download MP4** for a retained file on the matching, authorized revision. Check the export status and use the existing lease and idempotent retry flow. If an earlier save already succeeded, use that Saved Videos entry. If a live lease still belongs to another attempt, respect it and allow retry after it ends. Upload the existing bytes to the same export and verify the existing checksum and MP4 profile before publishing. A second tab, a lost completion response, or edits made after the original Render click must leave one saved result for that frozen snapshot. A save retry uses the frozen snapshot and its existing MP4.

Release the persistent copy after the server confirms the saved export or the user discards it. Keep unsaved copies eligible for recovery within the browser's storage limits. When the local file is gone and the server has no verified upload, the available action is an explicit **Retry render**. Keep signed upload URLs and lease credentials in memory during upload.

## Verification

1. Extend the existing staging workflow with a deterministic 30-second science Short at 1080 × 1920, 30 fps, and 48 editable timeline layers. Use a controlled provider stream through the actual worker. Insert invalid NDJSON and a syntactically valid but invalid middle-layer record, then send valid later layers. Check timeline arrival order, editable ready rows, **Needs attention**, the unresolved-only retry, and preservation of existing edits and effect dependencies.
2. Drop one autosave before commit and another after commit before the response arrives. Reload the editor and verify recovery in both cases. Change a different field in a second tab and confirm it survives the rebase. Change the same field in a second tab and confirm review or a new version preserves both choices. Include generation arriving between the failed request and recovery.
3. Click Render once in the browser. Interrupt the MP4 upload, reload, and click **Retry save**. Verify one encoder invocation and one verified saved export, the same frozen snapshot and SHA-256, 900 decodable frames, playback in Saved Videos, and zero server render jobs. Also cover a lost completion response, storage quota failure, and stale or mismatched owner and revision.
4. Report the matched provider benchmark separately from the deterministic recovery checks. Include the measured percentiles, validation and visual results, and which effort settings, if any, qualified for a default change.

This pass uses the current worker, timeline UI, revision API, and browser export lease. The implementation plan can choose module boundaries, the fixture harness, and the exact storage schema within these behaviors.
