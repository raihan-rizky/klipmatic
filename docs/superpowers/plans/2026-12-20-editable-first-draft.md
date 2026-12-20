# Editable First Drafts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give a guest a publishable first draft from an ordinary brief, with deliberate typography, consistent editable objects and the requested timing.

**Architecture:** Extend the existing Luna storyboard stream with optional text roles and explicit references to recurring objects. Resolve the design into ordinary layers at the worker checkpoints. The preview and browser encoder share the font fitter, drawing code and persisted timeline.

**Tech Stack:** Python worker and pytest, PostgreSQL checkpoints, TypeScript Canvas renderer, Vitest and the existing Chromium MP4 export.

**Spec:** [Approved design and original benchmark prompt](../specs/2026-12-20-editable-first-draft-design.md). Code baseline `66e3613` includes the repeated-grounded-subject fix.

## Global Constraints

- One prompt from a fresh guest, no registration or uploaded artwork required. Existing operator policies own allowances and refunds.
- Rp165,000/month for the stated VPS, AI and proxy at 100 completed 15-second videos. Use the existing provider call, browser encoder and storage. Record retries separately from guest charges.
- Keep the six-scene and 48-visual-track budgets. Preserve saved revisions, checkpointed runs, scoped edits, manual changes and undo.
- Kopi Pagi is the single live benchmark. At 1080 × 1920 and 30 fps its boundaries are frames 0, 150, 300 and 450. Each scene has exactly one centered cream title. Smooth cuts and quiet pops preserve the reading holds.
- The benchmark brand name should occupy 55–70% of the frame width at seven seconds. Kinetic entrances settle within 0.8 seconds with at least three seconds of readable hold per scene. Other briefs supply their own copy, layout priorities, scene count and pacing.

## Review Focus

- A long quoted name or an embedded line break survives fitting, including when the provider suggests shorter wording (tasks 1–2).
- Two objects grounded in the same phrase keep distinct artwork, and a backward reference resolves to the intended instance (task 3).
- A valid rigid assembly can move as one while the whole-mechanism pan regression still fails (task 3).
- An interrupted stream respects manually touched fields and keeps old checkpoints readable (task 4).
- An eclipse requesting no text, a shoe promo with no timestamps and an invitation with unequal intervals follow different rules (task 6).

---

Run Python commands from `apps/downloader` using the locked environment. For database tests, use the test database configured by the repo's pytest fixtures and CI. Run Bun commands from the repository root. Each task ends with a commit containing only its listed paths.

### Task 1 — Bind title roles and literal copy to shots

**Files:** Modify `apps/downloader/app/hyperframes/brief_planner.py` and `storyboard.py` in that directory. Test in `apps/downloader/tests/test_brief_planner.py`.

**Interfaces:** Extend the optional provider scene fields with `titleRole` (`primary`, `supporting`, `label`) and `titleQuote` (exact text). Store validated fields on the planned beat. `compile_storyboard_scene(planned, event) -> list[dict]` remains the caption entry point.

Use the real compiled title and scene groups in the assertions.

```python
assert title["text"] == "Panggung Utama"
assert title["textFit"]["verbatim"] is True
assert "alternate" not in title["textFit"]
assert [(g["start"], g["end"]) for g in concert_groups] == [(0, 90), (90, 240), (240, 450)]
```

- [ ] Add `test_title_quote_survives_caption_fill`. Use a timed brief quoting “Panggung Utama”, a different provider headline, and a short alternative. In the resulting title assert `text == "Panggung Utama"`, `textFit["verbatim"] is True` and `"alternate" not in textFit`. Cover curly and straight quote delimiters and an embedded newline. Add a concert timing test with an unambiguous shared seconds unit and assert ranges of `[(0, 90), (90, 240), (240, 450)]`. An unrelated price or age range leaves free pacing intact.
- [ ] Run `uv run --locked pytest -q tests/test_brief_planner.py -k title_quote`. Expect the mismatched wording assertion to fail on baseline.
- [ ] Bind the quote against the original brief at storyboard compilation. For an explicit complete schedule, bind within the corresponding time clause. Reject an ungrounded or wrong-shot quote through the existing repair path. A plain brief lets the planner infer roles and compose the headline. Missing roles use the existing caption layout. An explicit whole-brief “tanpa teks” or “no text” suppresses both captions and object-label text. Ignore such phrases inside quoted copy when determining the instruction. Preserve explicitly still text. For a typography-only shot, bind the role to one editable title and avoid publishing a second copy as a caption. Keep these directions in the same initial prompt. Extend `requested_durations(prompt, output)` to accept a shared seconds unit within a contiguous list that covers the selected duration. Preserve `frame_durations` for free pacing.
- [ ] Run the same tests plus `-k "title_quote or explicit_scene_times or fully_authored"` on the same test file. Expect all selected cases to pass.
- [ ] Commit as `Bind generated titles to brief copy and shot roles`.

### Task 2 — Compose legible kinetic titles in the actual output frame

**Files:** Add `apps/downloader/app/hyperframes/title_layout.py`. Modify `brief_planner.py`, `storyboard.py`, `packages/hyperframes/src/layers.ts` and `packages/hyperframes/src/generated-text.ts`. Test in `apps/downloader/tests/test_brief_planner.py`, `packages/hyperframes/test/layer-canvas.test.ts` and `packages/hyperframes/test/scene-direction.test.ts`.

**Interfaces:** `title_region(role: str, layers: list[dict], group: dict, output: dict) -> dict` returns normalized box and type sizing for a new role-directed title. Add optional `preserveWhole?: boolean` to `GeneratedTextFit` for new explicitly bound copy. Keep `layoutGeneratedText(layer, box, measure)` self-contained for the serialized export bundle.

Pass an optional keyword `placement: str | None = None` to `title_region` for a requested above/below relationship. Store the accepted box and role on the planned beat for caption fill. If both candidate regions collide, reserve a title band and re-stage the subject once before the storyboard checkpoint. Interpolate moving bounds conservatively across keys.

- [ ] Add `test_role_title_clears_moving_subject` and a renderer test for whole quoted copy. Verify a centered primary title clears the moving subject and stays inside the frame for portrait, landscape and square. With actual Inter Bold metrics at 1080 wide, assert `594 <= inkWidth <= 756` for the settled Kopi Pagi title. Assert `layout.lines.map(line => line.text).join(' ')` retains a long multiword quote that fits over two lines. Keep the existing legacy grapheme-ellipsis case passing.
- [ ] Run `uv run --locked pytest -q tests/test_brief_planner.py -k role_title` and `bun run test packages/hyperframes/test/layer-canvas.test.ts packages/hyperframes/test/scene-direction.test.ts`. Expect the new sizing and fit cases to fail.
- [ ] Reserve a centered, bounded region below or above the subject, honoring requested relative placement. Score both using actual placed subject extents at motion keys, camera bounds and clearance. Start primary lettering at 0.15 of the shorter output edge and supporting text at 0.086 for kinetic portrait briefs. Use a centered primary box up to 70% of the frame width. Fit to the available region and the actual words. These are role defaults, independent of the product or language. Use available bundled bold weights for kinetic titles. Retain manual positioning and the current default box for unmarked plans. Resolve the final box and fit fields during caption checkpointing. For new whole-copy titles fit the full wording independently of the reading-unit estimate. Wrap at words, then at grapheme boundaries for an oversize token, within the minimum size. Flag genuinely infeasible content through the existing review signal, retain the source text and never treat an abbreviated result as a passing benchmark. Preserve legacy rendering for older layers.
- [ ] Re-run both suites. Use a real bundled-font browser sample in task 6 for ink width. In Vitest use the existing injected text measurer for deterministic geometry. Check frame 24 has the complete title, and a title with entrance `none` is complete from its start.
- [ ] Commit as `Compose kinetic titles around scene artwork`.

### Task 3 — Carry artwork and pose across cuts

**Files:** Add `apps/downloader/app/hyperframes/recurring_art.py`; integrate in `brief_planner.py`. Add `apps/downloader/tests/test_recurring_art.py` and extend `test_brief_planner.py`.

**Interfaces:** Use optional scene `instances`. A definition names `id` and `parts` (existing local element IDs). A use names `fromScene`, `id` and optional seven-channel translation keys in the existing format, with neutral scale, rotation, opacity and reveal. The pair of scene ID and instance ID identifies one assembly. `expand_instances(scenes: list[dict]) -> list[dict]` produces bounded scene records with independently owned parts. Keep source-part IDs in the transient beat. Add `carry_pose(beat: dict, slots: list[dict], previous_scenes: list[dict], output: dict) -> None` immediately after placement and before saving the new scene. It applies the referenced terminal pose in output coordinates.

- [ ] Write `test_instances_keep_identity_and_pose`: define two differently colored shoes with the same subject evidence. Reuse only the right shoe. Assert `reused["color"] == right["color"] != left["color"]`, normalized contours and relative handle/trim anchors match, and edits to the copied drawing leave the source untouched. In a three-shot integration fixture with different framing, assert each rigid part's incoming screen-space anchor agrees with its previous terminal anchor within one output pixel for a continuity cut. Verify forward, unknown and duplicate references fail before any plan checkpoint.
- [ ] Run `uv run --locked pytest -q tests/test_recurring_art.py tests/test_brief_planner.py -k "instance or shared_pan"`. Expect missing expansion and pose failures.
- [ ] Expand only same-run backward references ahead of per-scene artwork validation and mechanical track reservation. Materialize deep copies, remap local links and attachments, and check ID collisions and expanded limits including 16 elements per shot. Reuse the final visible geometry and paint, then apply shot-local movement. Where staging or camera differs, convert the prior placed pose to the new scene's coordinates before persisting the slots. Keep transient effects such as steam outside the rigid definition. Count a validated rigid instance as one object for common-pan analysis. Continue grounding every depicted subject and checking mechanical drive/contact independently. Distinct artwork can be defined explicitly for a requested variant.
- [ ] Run `uv run --locked pytest -q tests/test_recurring_art.py tests/test_brief_planner.py tests/test_coupled_motion.py`. Expect no regressions for repeated subject IDs, coupled mechanisms, or the catalog profile/aspect matrix.
- [ ] Commit as `Reuse editable artwork for recurring scene objects`.

### Task 4 — Verify checkpoint recovery and independent editing

**Files:** Modify `apps/downloader/tests/test_brief_planner.py` and, where necessary for the new fields, `apps/downloader/app/hyperframes/layer_generation.py`. Extend the existing manual-edit coverage in `apps/downloader/tests/test_hyperframe_layer_stream.py`.

**Interfaces:** Persist expanded `storyboardPlan` in the existing `checkpoint_plan` transaction. Resume `generate_storyboard` using the stored beats and `resumeSceneIds`. Publish literal title copy, box, fit settings and entrance via the existing touched-field-aware layer checkpoint.

- [ ] Add `test_resumed_brief_keeps_edited_instance_and_title`. Pause after a scene is checkpointed, edit a color and title, then supply only the remaining caption record. Assert `state == "ready"`, `len(ids) == len(set(ids))`, the edited fields survive and the other shot retains its own color. Replay an old plan without new fields and compare its emitted layers with the saved expected document.
- [ ] Run `uv run --locked pytest -q tests/test_brief_planner.py tests/test_hyperframe_layer_stream.py -k "resumed_brief or keep_manual_edits"` against the test DB. Verify the regression exercises a real interruption. If the existing checkpoint already passes, retain the proof and skip production changes for this task.
- [ ] Fix only field loss or ordering exposed by the test. Re-run the same command and require the original tests and both resume paths to pass.
- [ ] Commit as `Verify first-draft continuity through interrupted generation`.

### Task 5 — Reduce sound prompt size for named cues

**Files:** Modify `apps/downloader/app/hyperframes/sound_cues.py`, `layer_generation.py` and `apps/downloader/tests/test_sound_cues.py`.

**Interfaces:** `sound_candidates(prompt: str, catalog: dict[str, dict]) -> list[dict]` returns existing sound entries. `sound_prompt(request)` serializes that list in the current request. Source validation and playback still use the full catalog.

- [ ] Add `test_named_sound_shortlist` and assert `"builtin:sfx:pop" in ids`, `len(ids) <= 12` for the single soft-pop brief, and the serialized payload is smaller than the full catalog. Check an ambiguous brief yields the broad list, multiple named cues survive selection, and disabled/resumed sound plans emit no new catalog.
- [ ] Run `uv run --locked pytest -q tests/test_sound_cues.py -k "shortlist or catalog"`. Expect the full-list size assertion to fail.
- [ ] Match existing catalog IDs, names and groups locally, including the established “pop lembut” alias. Keep explicitly matched cues, then fill remaining shortlist slots by match strength with a stable ID tie-break. Preserve the broad fallback and mechanical contact cues. No provider call is needed for retrieval.
- [ ] Run `uv run --locked pytest -q tests/test_sound_cues.py tests/test_brief_planner.py -k "sound or soft_pop or catalog"`. Require the .30 soft-pop volume and existing contact/stop coverage.
- [ ] Commit as `Shortlist requested sounds within the existing generation call`.

### Task 6 — Prove generality and the first guest download

**Files:** Add `apps/downloader/tests/fixtures/first_drafts.json`, `apps/downloader/tests/test_first_draft_replay.py` and `apps/web/scripts/verify-first-draft.mjs`. Reuse the browser export flow in `apps/web/scripts/staged-browser-export.mjs`. Use a disposable test database for worker replay.

**Interfaces:** Each fixture supplies `prompt`, `output`, `records` and `expected`. Include the original prompt verbatim from the spec. The parametrized replay test writes each compiled composition to its pytest temporary directory. When `KLIPMATIC_FIRST_DRAFT_EVIDENCE` is set, copy it to that directory as `<fixture-id>.json` for browser replay. The browser checker accepts `--document PATH --output-dir DIR` for replay or explicit `--live ORIGIN --output-dir DIR` for a guest run.

- [ ] Build four fixtures. Assert the running-shoe discount is exactly “30%” and the chosen shoe recurs with free pacing. For a solar eclipse assert `texts == []` and the Moon crosses the Sun's projected disk from Earth's viewpoint. Capture this in an Earth-view shot and keep a wider layout available to explain the three-body relationship. For an invitation use supplied quoted title, location and date and assert `ranges == [(0,90),(90,240),(240,450)]`. For Kopi Pagi assert `titles == ["Selamat pagi","Kopi Pagi","Seduh harimu"]` and each group spans 150 frames. For the concert fixture include “0–3 detik, lokasi 3–8, tanggal 8–15” with supplied copy in the appropriate clauses. Record actual layer geometry and native sound IDs. Keep fixture strings out of generator code.
- [ ] Run `uv run --locked pytest -q tests/test_first_draft_replay.py`. Replay through the normal worker with an injected recorded stream and the fixture duration (the older test helper defaults to 10 seconds). Require one provider-stub dispatch, zero outbound calls, no user retry, and a ready composition for each.
- [ ] Add local browser replay with real bundled fonts, the native renderer/exporter and a phone-sized review. In document mode use only a loopback asset server and a disposable browser profile, loading the captured composition directly. Use the staging browser-export harness as the reference for Chromium setup and MP4 packet checks. Run `node apps/web/scripts/verify-first-draft.mjs --document <compiled-composition.json> --output-dir <evidence-dir>` for each captured document. Record observed ink bounds, continuity at cuts, motion direction, text clearance and entrance/hold frames. Classify fixtures as deterministic coverage. Real first-draft quality for the three other genres is assessed on ordinary user-approved examples as available.
- [ ] Run the full impacted Python suites and `bun run test`, `bun run typecheck` with the normal CI prerequisites. Require green worker, layout, browser export and metering checks. Commit fixtures and the verifier as `Exercise first drafts across four distinct briefs`.
- [ ] After release authorization and a healthy deployment, run `node apps/web/scripts/verify-first-draft.mjs --live <production-origin> --output-dir <evidence-dir>` once. Persist a fresh guest profile and submission receipt before polling. Resume the same revision on interruption. Record quota 3 before submit, 2 after download and refresh, zero pending, provider attempts, prompt bytes and preview time. Decode the first downloaded MP4, check 450 frames and the two cuts, compare cup geometry and actual audio with the bundled pop, and watch/listen at phone size. Ask the designated reviewer whether they would publish it untouched. Edit a manual copy and verify save, reopen and export. A failed first attempt stays in the evidence. Keep exports, profiles and private receipts outside Git.
