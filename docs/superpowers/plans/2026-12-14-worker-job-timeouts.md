# Queue Recovery and Parallel Workers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal**  
Bound queue wait and worker execution, run up to three jobs per feature, and show live worker capacity and diagnosable retry states.

**Architecture**  
PostgreSQL coordinates claims, deadlines, capacity reservations, and recovery for both workers. The workers enforce the deadlines locally and report their capacity. Owner-scoped status and recovery use the same database state.

**Tech stack**  
PostgreSQL, psycopg, Python, TypeScript, Next.js, React, Vitest, pytest.

**Spec**  
[Approved queue and worker design](../specs/2026-12-14-worker-job-timeouts-design.md)

## Global constraints

- Use the database clock and the current eligible queue period. The recovery checkpoints are minutes 1 through 4. **Coba lagi** appears after 5 minutes.
- Admit up to three active attempts per job type across all worker instances. Retain expired reservations during bounded cleanup and keep existing priority and scheduled retry delays.
- Use the execution budgets in the spec, a maximum cleanup grace of 15 seconds, and worker health refreshed every 10 seconds with 30-second expiry.
- Keep the established ownership checks and partial results. Log categorical outcomes and identifiers using an allowlist. Expose only aggregate capacity and safe status to clients.

## Review focus

- Three jobs in flight in each of two features can coexist while additional work waits. Contending workers cannot overbook or take the same job twice.
- A delayed retry, refresh, capacity shortage, or skipped checkpoint preserves the correct eligible time and attempt count.
- Worker loss and a deadline firing during active I/O have distinct outcomes. The old attempt cannot publish results or free a newer reservation.
- A worker can be alive and busy while a dependency is unavailable. The status card distinguishes exhausted capacity, unavailable capacity, and stale data.
- Concurrent retries preserve ownership, existing attempts, and complete or partially completed domain results.

## Files and responsibilities

| Area | Files |
| --- | --- |
| Shared claims and recovery | `packages/db/migrations/0009_worker_job_control.sql` and `packages/db/src/schema.ts` |
| Media and generation worker | `apps/downloader/app/{worker,queue,reaper,job_execution,source_session,attempt_supervision}.py` and `apps/downloader/app/hyperframes/lease.py` |
| Render worker and renderer | `apps/hyperframes-worker/src/{main,queue,renderer,coordinator,storage,layerExport}.ts` and `apps/hyperframes-renderer/src/{server,runtime}.ts` |
| Status and manual retry | `apps/web/lib/{projectJobs,workerJobs,observability,errorMessages}.ts`, project status and retry routes, `JobProgress.tsx`, and HyperFrames status and recovery consumers |
| Coverage | `packages/db/test/workerJobs.test.ts`, existing Python worker and queue suites, and web progress and retry tests |

## Task 1 — Shared claims, deadlines, and active capacity

**Interfaces**

- `claim_worker_job(owner text, supported text[], resource text default null)` returns one job or no rows. It sets a fixed deadline and reserves the feature and resource within the claim.
- `settle_worker_job(job_id uuid, code text, owner text, attempt integer, stopped boolean)` settles an expired or stopped claim exactly once, respecting its retry cap. `recover_worker_jobs(supported text[])` finds overdue or lost attempts without blocking other claims.
- `worker_queue_checkpoint(supported text[])` returns each latest due checkpoint in minutes 1 through 4 at most once per eligible period. `worker_availability(feature text)` returns safe status, available count, and observation time.
- Both workers can publish readiness for an execution lane in the private worker capacity table. Shared resource lanes are counted once.

- [ ] Add PostgreSQL assertions for two independent features at three claims each, an unchanged fourth job, a 15-second reservation for unconfirmed timed-out work, one minute checkpoint when two observers race, and stale or duplicate health records.
- [ ] Run `vitest run packages/db/test/workerJobs.test.ts`. The unimplemented claim and capacity functions fail.
- [ ] Add the migration and schema. Use a short per-feature lock around counting and selecting an eligible job, and a separate short reservation lock when claiming a renderer. Fence recovery by owner and attempt. Use the existing backoff and settle the affected domain item on exhaustion.
- [ ] Rerun the database assertions including authenticated role restrictions and commit the shared interface.

## Task 2 — Bounded media and generation execution

**Interfaces**

- `app.queue.claim_job(conn, worker_id, supported_types)` reads the shared claim and its deadline. Existing `complete_job` and `fail_job` preserve their caller contracts.
- `app.attempt_supervision` runs a claimed job in a killable execution process with a separate connection. Each production execution lane reports readiness and its supported types.

- [ ] Add pytest coverage for a blocked attempt stopping within the cleanup allowance, worker pickup after a timeout, late claim fencing, and a second job type progressing when the first has three active claims.
- [ ] Run the worker, queue, and reaper pytest cases. Verify the new supervision and settlement expectations fail before implementation.
- [ ] Wire claim, heartbeat, and result fences to the durable deadline. Run up to three isolated execution lanes and let the supervisor handle deadlines outside the job body. Use shared recovery and per-minute checkpoint events. Keep source identities and temporary resources scoped to each attempt.
- [ ] Rerun the Python tests and commit the worker implementation.

## Task 3 — Bounded HyperFrames pipeline

**Interfaces**

- `claimRenderJob(sql, workerId, resourceKey?)` uses the shared claim. `processHyperframeJob(sql, job, dependencies)` retains its signature with optional cancellation in the dependency transports.
- A renderer client and its storage calls accept abort signals. The renderer response distinguishes execution timeout from composition validation and presents its own categorical logs.

- [ ] Add tests for independent claims on two renderer endpoints, one renderer resource shared by two coordinators, expired ownership, cancellation, and retry after a timeout with an existing export or partial scene.
- [ ] Run `vitest run apps/hyperframes-worker/test/coordinator.test.ts` and the renderer deadline checks. Verify the new behavior fails where the transport and worker deadline are missing.
- [ ] Wire the coordinator to a bounded pool of isolated renderer targets. Keep one session per renderer. Pass the attempt deadline through storage, render transport, and process cleanup. Use the shared recovery and capacity reports. Store new result bytes under safe attempt-specific or content-addressed keys.
- [ ] Rerun the coordinator and renderer tests and commit the worker changes.

## Task 4 — Owner status, recovery, and diagnostics

**Interfaces**

- `getProjectJob` adds queue and execution timeout state, queue deadline, and a capacity snapshot. `retryProjectJob` accepts an optional typed retry reason and preserves the existing failure retry contract.
- `workerJobs.ts` reads aggregate capacity and settles an expired claim for an owned HyperFrames job when the corresponding retry action is requested.
- `WorkerAvailability` renders a compact optional snapshot in the active progress UI.

- [ ] Extend status, retry, and UI assertions for 4 minutes 59 seconds and 5 minutes, future backoff, worker pickup versus retry, expired execution with the worker away, and a changing or stale worker count.
- [ ] Run the project job status and retry suites to see the new assertions fail.
- [ ] Implement the status projection and guarded retries. Emit queue timeout and retry results through the existing structured logger. Bind **Waktu tunggu antrean habis.**, **Waktu pemrosesan habis.**, **Coba lagi**, and **2 slot worker tersedia** to the appropriate states. Reuse availability on HyperFrames generation and export views.
- [ ] Rerun the web tests and commit the status and recovery changes.

## Task 5 — Verify the whole branch

- [ ] Run the full TypeScript test suite, workspace typecheck, and Python worker tests against disposable PostgreSQL.
- [ ] Exercise queue timeout, retry, worker availability, and concurrent claims with real local processes. Use a short injected deadline for cancellation tests. Check the log fields and redaction.
- [ ] Review the changes against the approved spec and record any host-dependent verification limits.
