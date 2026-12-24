# Automatic Style-Aware Prompt Refinement Implementation Plan

> **For agentic workers** Use `superpowers:executing-plans` for native implementation. Track the steps below in order.

**Goal** Expand short ideas into connected, style-matched motion briefs inside Generate.

**Architecture** Add concise direction to the existing Python storyboard prompt. Keep the original brief, selected style, and worker record format. Pass the opening and resolved state of approved neighboring shots into repairs.

**Tech stack** Python, pytest, and Klipmatic's existing Chromium reference reviewer.

**Spec** [Automatic style-aware prompt refinement](../specs/2026-12-22-automatic-style-aware-prompt-refinement-design.md)

## Global constraints

- Keep the original prompt as the source of facts and verbatim copy. The selected style controls the visual and motion techniques, and supplied brand details apply to the brand.
- Use the existing Generate action, model request, supported storyboard records, and rendered style review. Keep explicit timings, pure wordmark briefs, saved shots, and user settings.

## Review focus

- A vague YouTube promotion with only a name gives the editor useful creative direction without unsupported claims.
- A square or wide output uses its own settings. The placement guidance for vertical social video applies to 9:16.
- An explicitly timed brief keeps its supplied time intervals, quotes, assets, and sound preference.
- A repair gets the approved shots' visual states and existing timeline positions. Older checkpoints still resume.
- A caption-only resume keeps its existing instruction and the literal Swiss wordmark path keeps its current content.

## Task 1. Direct initial and repaired storyboards

Files `apps/downloader/app/hyperframes/brief_planner.py`, `apps/downloader/app/hyperframes/reference_repair.py`, `apps/downloader/tests/test_brief_planner.py`, and `apps/downloader/tests/test_reference_generation.py`.

- [x] Add `test_promo_refinement_uses_the_original_brief_and_selected_medium` for the same Klipmatic prompt in Swiss and Bento styles plus Auto. Check the selected medium, original brief, visible opening, matching action across cuts, readable close, and claim grounding.
- [x] Add `test_refinement_respects_a_timed_brief_and_output_settings` for a wide 15-second brief with exact copy, an image ID, and sound disabled. Check the untouched input, its fixed frame intervals, and absent sound catalog. Assert that the 9:16 directions only appear for portrait. Add `test_caption_resume_does_not_plan_new_shots`.
- [x] Extend the worker repair regression to assert the approved shots retain their `before`, `action`, and `payoff` in the repair context and keep their timeline placement. Check that a legacy checkpoint with only `action` still produces usable context.
- [x] Run the focused prompt and repair tests and observe the new assertions fail before implementing.
- [x] Update `brief_prompt(run, output, starter, asset_ids, fonts, estimate, sounds, *, repair=None)` to add the approved refinement direction for new storyboards and targeted repairs. Use the existing scene record fields for the direction and carry the selected film and output data through unchanged.
- [x] Keep `before` and `payoff` next to `action` in `compile_brief_shot(...)` and include that sequence in `repair_context(state, direction)` for approved shots. Use the keys present in legacy saved beats. Keep retry selection, frame intervals, and literal wordmark handling.
- [x] Run `pytest tests/test_brief_planner.py tests/test_reference_generation.py -q` in `apps/downloader` with disposable PostgreSQL and the bundled Chromium reviewer. Check the same short Klipmatic prompt against two contrasting rendered storyboard fixtures, including the opening, motion through all beats, and the closing copy.
