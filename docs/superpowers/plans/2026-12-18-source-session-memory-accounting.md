# Source Session Memory Accounting Implementation Plan

> **For agentic workers** Use superpowers:executing-plans for native execution. Use the checkboxes to record verified steps.

**Goal** Let a new video reach candidate analysis when shared browser pages would have triggered a false memory limit.

**Architecture** The Coolify worker measures PSS for processes owned by one source session. The existing admission check uses host and cgroup headroom, and Docker enforces the container limit. Persistent sampling failures and genuine session-limit failures follow their respective queue paths.

**Tech Stack** Python 3.12, Linux procfs and cgroup v2, PostgreSQL, Chrome DevTools MCP, pytest, Vitest, and Docker.

**Spec** [Penghitungan memori sesi sumber Klipmatic](../specs/2026-12-18-source-session-memory-accounting-design.md)

## Global constraints

- Use 1.5 GiB per session (1,610,612,736 bytes), 950 MiB of admission headroom (996,147,200 bytes), and a 2 GiB Docker ceiling (2,147,483,648 bytes).
- Apply the existing disk reserve and profile and staging quotas. Honor the 120-second bootstrap deadline, 5-second worker heartbeat, and current media deadlines.
- Allow up to three running jobs per feature, subject to actual worker slots. Show the five-minute queue timeout and use the existing retry endpoint. Use up to three attempts with 60- and 300-second delays for transient sampling failures.
- Collect diagnostic counts and byte values in the allowlisted worker logs. Keep the native Chrome, proxy configuration, and source transfer inside the existing private worker boundary.
- Use isolated databases, storage, and worker containers for verification. Push, production rollout, and live replay require explicit authorization.

## File structure

| Path | Responsibility |
|---|---|
| `apps/downloader/app/session_resources.py` | Process identity, PSS sampling, session ceilings, and diagnostic byte readings |
| `apps/downloader/app/source_session.py` | Monitor complete and partial samples, keep the job and phase context, and cancel the owned session |
| `apps/downloader/app/worker.py` | Use the session budget when calculating how many source lanes the container can host |
| `apps/downloader/app/observability.py` | Accept the four numeric memory fields in structured logs |
| `apps/downloader/tests/test_session_resources.py` and `apps/downloader/tests/test_source_session.py` | Cover shared and private memory, sampling races, cleanup, and error propagation |
| `apps/downloader/tests/test_worker.py` | Verify capacity deferral and bounded automatic retry through the worker |
| `apps/downloader/scripts/verify_worker_image.py` | Prove sampling works on live Chrome and MCP processes under the pinned container restrictions |
| `docs/operations/browser-source-sessions.md` | Document memory units, queue behavior, events, and release verification |

## Review focus

- A shared-memory fixture produces summed RSS above the budget and PSS below it. The session must continue when the PSS is within budget. Task 1.
- A PID exits, is reused, or returns malformed PSS during a sample. A dead identity is discarded and an unreadable live identity makes the sample partial. Task 1.
- A complete sample separates two partial samples or a real session exceeds its memory budget. Only three consecutive partial samples trigger the sampling error, and a confirmed overage causes immediate cleanup. Task 2.
- Host memory changes after a claim or a user taps retry twice after five minutes. Preserve the available attempts and use one active replacement. Task 2.
- Chrome and MCP are visible only briefly during startup. The fixture must observe their PSS before Chrome closes, with the runtime privileges used in Coolify. Task 3.

## Task 1. Measure memory owned by a source session

**Interfaces** In `session_resources.py`, define `SessionMemorySample(pss_bytes: int, complete: bool)`, `_read_pss_bytes(pid: int) -> int`, `sample_session_memory(identities: list[ProcessIdentity]) -> SessionMemorySample`, and `memory_log_fields(limits: SessionLimits, sample: SessionMemorySample) -> dict[str, int]`. Rename the session setting to `SessionLimits.pss_bytes` and update the media-lane calculation to use that budget. `check_resources(limits, manifest, *, phase: str | None = None) -> SessionMemorySample` checks the existing quotas and returns a complete or partial sample. It raises the existing terminal `RESOURCE_LIMIT/MEMORY_LIMIT` on a complete sample above the PSS ceiling.

- [ ] **Add failing resource tests.** In `test_session_resources.py`, cover exact `Pss:` parsing with `Pss_Anon:` also present, zero PSS, and corrupt or missing data. Verify that 128 KiB becomes 131,072 bytes, a live unreadable PID yields `complete is False`, and an exited or reused PID contributes zero. Keep the existing disappearing-process regression. Add a Linux fixture with 13 processes mapping the same 128 MiB region. Assert measured summed RSS exceeds 1,610,612,736 bytes, PSS stays below it, and `check_resources` succeeds. With a private allocation over a reduced test budget, assert the terminal `MEMORY_LIMIT` and that a sample exactly at the configured limit succeeds.
- [ ] **Verify red.** From `apps/downloader` on Linux, run `uv run --locked pytest -q tests/test_session_resources.py`. Confirm the cases fail against the summed-RSS implementation.
- [ ] **Implement the measurement.** Read only the exact `Pss:` value in `/proc/<pid>/smaps_rollup` and convert KiB to bytes. Check the same stored process identity before and after the read. Count each owned identity once. Retain resource checks for disk, profile, and staging even when a PSS sample is partial. Apply the PSS budget only to a complete sample. Keep startup lane sizing based on the configured budget.
- [ ] **Record real limit violations.** Emit `source.memory.limit` at the guard with `reason=MEMORY_LIMIT` and the phase. Allow only nonnegative integer values for `session_pss_bytes`, `session_pss_limit_bytes`, `cgroup_memory_bytes`, and `cgroup_memory_limit_bytes`. Include available finite cgroup readings from `memory.current` and `memory.max`. In the private-allocation test, assert the session byte fields and ensure raw procfs and source data are absent from the diagnostic.
- [ ] **Verify green.** Run the resource tests again. Check that all tests pass and the terminal guard is exercised only by the private allocation.
- [ ] **Commit the measurement and resource tests.** Use `fix: measure source session memory with PSS`.

## Task 2. Handle partial samples and queue capacity

**Interfaces** In `source_session(request, *, runner, limits, heartbeat, observe)`, use the sample returned by `check_resources` on each existing monitor interval. Return the existing `INTERNAL/BROWSER_UNAVAILABLE` error after the third consecutive partial sample and add the current phase to it. Record the diagnostic reason `PSS_SAMPLE_UNAVAILABLE` when entering the partial state. The diagnostic `source.memory.sample` uses `status=partial` or `status=complete` so operators can distinguish a measurement interruption from a session that exhausted its memory budget.

- [ ] **Add failing monitor tests.** In `test_source_session.py`, feed samples in the order partial, partial, complete, partial, partial. Assert the session continues and logs one recovery between interruption episodes. Feed three consecutive partial samples during bootstrap and assert the transient error survives the helper cancellation, the event includes the job, attempt, and phase, and the session's processes and files are cleaned up. Inject a completed sample exceeding the test budget and verify terminal cleanup releases the slot for a subsequent session.
- [ ] **Cover queue behavior.** In `test_worker.py`, exercise `run_claimed` for an ingest handler that meets `RESOURCE_LIMIT/CAPACITY` before creating a source session. From an unstarted job, assert the post-deferral row is queued with zero attempts, its original queue readiness, and a clear claim. Run one claim-loop cycle with the same source limits and memory shortage. Assert that ingest is reported as blocked and the attempted claim only receives the eligible light job types. Claim it when memory becomes available and assert the same ID with attempt one. Exercise the measurement error through the same worker entry point and assert retry at about 60 and 300 seconds before exhaustion. Keep the existing worker availability and project tests as the assertions for available slot counts, a five-minute wait, and duplicate retry clicks.
- [ ] **Verify red.** With `TEST_DATABASE_URL` and `DATABASE_URL` pointed at an isolated PostgreSQL, run `uv run --locked pytest -q tests/test_source_session.py tests/test_worker.py` from `apps/downloader`. Check that the new monitor tests fail for the missing transition and bounded cancellation.
- [ ] **Implement the transitions.** Keep a count of consecutive partial samples in the monitor thread and reset it with each complete sample. Emit `source.memory.sample` only when entering or recovering from the partial state. Copy the current logging context into the monitor thread. Set phases to `bootstrap` before readiness, `source` while the relay is active, and `direct_media` after closing it. Route both terminal overage and exhausted sampling through existing cancellation and cleanup. Use existing claim deferral and retry settlement.
- [ ] **Verify green and integration.** Rerun the Python tests. Confirm the claim-loop test observes unavailable capacity before any ingest claim. From the repository root, run `bun run test packages/db/test/workerJobs.test.ts apps/web/test/projectJobRetry.test.ts apps/web/test/JobProgress.test.tsx` with the isolated database. Require all targeted checks to pass.
- [ ] **Commit monitoring and queue verification.** Use `fix: handle interrupted source memory sampling`.

## Task 3. Qualify the pinned worker and uncached analysis

- [ ] **Extend the worker-image fixture.** In `verify_worker_image.py`, record at least one complete PSS sample while owned pinned Chrome and MCP processes are alive. Use the fixture source response as a bounded synchronization point so the test waits for a sample during bootstrap. Record whether the sample was complete and the longest sampling duration in the existing JSON report. Fail the image check if the sample is missing or the check exceeds the configured heartbeat interval. Verify the report also records decodable media and successful cleanup.
- [ ] **Run the clean image check.** Build with `docker build --build-arg SOURCE_REVISION="$REV" -f apps/downloader/Dockerfile -t klipmatic-worker-check .`. Run the existing `worker-image` workflow command from `.github/workflows/ci.yml` with the 2 GiB limit, offline network, dropped capabilities, and writable scratch mount. Require exit zero and a report that passes the new PSS and existing cleanup assertions.
- [ ] **Run the real ingest test in staging.** Start the candidate worker in a disposable Coolify-equivalent stack with private PostgreSQL and MinIO. Use the previously authorized YouTube source `CdZccrrQiCA` in a fresh project with empty source, audio, transcript, and candidate caches for that video. Through the web UI, verify **Ambil video**, transcription, highlights in **Riwayat Analisis**, and actual playback of one candidate. Record the revision, state transitions, memory diagnostics, and cleanup. Require the ingest to finish via a fresh source session and the candidate preview to produce playable media.
- [ ] **Update the operator runbook.** Record PSS versus cgroup meanings, the thresholds, sample-event fields, temporary retry behavior, and the evidence required for release.
- [ ] **Commit the fixture and runbook.** Use `test: qualify source memory on the pinned worker`.
- [ ] **Release after explicit approval.** Use the existing GitHub Actions and Coolify pipeline, verify matching web and worker revisions and public health, then complete one authorized cold ingest and playable preview in production.

[Linux procfs](https://www.kernel.org/doc/html/latest/filesystems/proc.html) · [Linux cgroup v2](https://www.kernel.org/doc/html/latest/admin-guide/cgroup-v2.html)
