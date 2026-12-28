# Editable JSON Drafts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** Save renderable shots as editable draft layers after one model response and retry only unresolved shots.

**Architecture:** The worker requests one JSON object containing the existing typed generation records. It compiles each storyboard shot, then saves the usable layers and unresolved shot IDs together under the job lease.

**Tech Stack:** Python, HTTPX, PostgreSQL, Next.js, Vitest, pytest

**Spec:** `docs/superpowers/specs/2026-12-28-editable-json-drafts-design.md`

## Global constraints

- Keep one model request per attempt and use existing usage limits and personal-key authorization.
- Keep the current editable timeline format and old draft recovery.
- Validate ownership, timing, schema and renderer limits before inserting layers.

## Task 1. Complete provider response

**Files:** `layer_response.py`, `personal_keys.py`, `metering.py`, `layer_generation.py`, the generation prompt builders, and affected provider and worker tests in `apps/downloader`.

- [ ] Test that a single HTTP response yields the typed records and actual usage. Cover incomplete JSON, timeout, and native provider response shapes.
- [ ] Implement `provider_records(key, prompt, ...)` and `metered_records(conn, job, provider, prompt, ...)` returning a list. Preserve HTTPS pinning for personal keys and the response deadline and byte limit. Request a `records` object in the prompts and replace live model estimates with the existing waiting state.
- [ ] Run the affected Python tests. Search the runtime and scripts for obsolete streaming imports and event handling.

## Task 2. Save drafts and retry unresolved shots

**Files:** `layer_generation.py`, `reference_repair.py` or its replacement, `brief_planner.py`, and affected editor progress and Retry callers in `apps/web`.

- [ ] Replay a 30-second portrait storyboard with still renderable art, a recoverable bad animation, and a shot with no usable artwork. Assert that the first two save, one call is made, and Retry requests only the last shot at its original interval. Cover concurrent user edits, a lost lease, and an older saved Retry.
- [ ] Compile shots locally. On a recoverable validation error, keep supported objects and simplify invalid motion or attachments. Leave unusable shots unresolved. Write the result and shot progress together, keeping existing edits and scopes. Remove mandatory film review and automatic creative repair calls.
- [ ] Show the partial result with the existing editor Retry controls. Keep legacy shot state readable and authorize one request for personally funded retries.
- [ ] Run affected pytest and Vitest suites against a disposable local PostgreSQL instance. Run TypeScript type checking and GitNexus diff review.
