# Reference Review Recovery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal** Recover valid shots when the worker's first visual-review render fails.

**Architecture** Keep the existing painter and batched visual verdict. The browser driver returns safe phase and reason data. The Python review loop retries transport failures and can fall back to per-shot rendering under a shared deadline.

**Tech stack** Python, Pytest, Node.js, Puppeteer, Chromium.

**Spec** [Reference review recovery](../specs/2026-12-24-reference-review-recovery-design.md)

## Constraints

Visual review is required. The browser budget is 240 seconds per batch and its recovery, with at most 75 seconds per invocation. Recovery uses one transient retry and existing per-shot review. Locked timing uses the existing weight fallback of 3. Provider authorization, reviewer checks, and approved edits stay intact.

## Review focus

- Browser timeout or disconnect followed by successful retry.
- Browser deadline exhausted or binaries missing.
- A persistent painter failure affects a single shot and the reviewer receives the remaining frames once.
- A malformed response remains unable to approve a shot.
- Invalid weight on a locked interval leaves its timing and visible-action checks intact.

## Task 1. Renderer diagnostics

- [x] Add tests in tests/test_reference_generation.py for a typed timeout, missing runtime, and malformed driver output.
- [x] Run those tests and confirm the old renderer raises a generic error or fails before classifying the failure.
- [x] In browser-runtime/reference-take.mjs, report safe launch, page setup, navigation and frame stages. In app/hyperframes/reference_review.py, turn those failures into a typed error, log structured diagnostics, and accept a render timeout from the caller.
- [x] Run the renderer regression tests and the browser driver's syntax check.

## Task 2. Recovery and locked timing

- [x] In tests/test_reference_generation.py, exercise one retry without another provider call, isolated recovery with one bad shot, a shared deadline, and invalid weight on a locked interval.
- [x] Run those cases against the current review loop to verify the gaps.
- [x] In app/hyperframes/reference_repair.py, retry a transient failure once and isolate shots when the batch fails. Batch successful strips for the existing reviewer. In app/hyperframes/brief_planner.py, reuse the default weight once shot timing is locked.
- [x] Run the affected Python suites. Verify the real Chromium review if the local browser and player are available. Review the final diff and GitNexus changes.

## Verification

The worker suites passed 105 tests with five Chromium-dependent tests skipped in that run. A separate run with the built player and Chrome passed all eight Chromium cases. The real browser driver also reported a deliberately failed launch with the expected phase and reason. The production-baseline GitNexus context and impact queries ran. The new worktree index did not finish, so the final caller and diff review used the source directly.
