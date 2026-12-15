# Coolify worker production rollout implementation plan

> **For agentic workers** Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task by task. Record progress in the checkboxes.

**Goal** Qualify the HyperFrames and clip worker release on the existing Coolify stack, with an independent execution deadline and a deploy check that proves the queue can produce a playable export.

**Architecture** PostgreSQL remains authoritative for claims, capacity and retries. The media supervisor checks its clock while a separate process renews the lease. An isolated Linux Compose run and the authenticated Coolify runner share a private smoke command that uses the ordinary jobs and storage paths.

**Tech stack** Python 3.12, psycopg, PostgreSQL, Bun, Vitest, FFmpeg, MinIO, Docker Compose, GitHub Actions and Coolify.

**Spec** [Approved Coolify worker production design](../specs/2026-12-15-coolify-worker-production-design.md)

## Global constraints

- Keep the existing queue recovery checks at minutes 1–4 and **Coba lagi** after five eligible minutes on **Kandidat klip**. Keep the existing retry rules, job-type deadlines and 15-second cleanup allowance.
- PostgreSQL admits up to three active jobs per type across instances. Enable the renderer count demonstrated on the existing host. Production starts from one renderer. Three slots require three overlapping real exports.
- Use the release images and resource limits in an isolated Linux staging stack. The private smoke run has a five-minute budget after startup. Its receipt identifies the exact tested revision.
- The production trigger accepts the tested current `main` revision. Treat a deployment and any production rollback as separately authorized operations.
- Run Python commands from `apps/downloader` with the CI test database configured. Run Bun and deployment test commands from the repo root. Use the versions pinned in `.github/workflows/ci.yml`.

## Review focus

- A database heartbeat stalls during a live attempt. The supervisor stops the job within its cleanup window and recovers the lane. `test_stalled_renewal_preserves_cleanup_deadline`, Task 2.
- Two checks share a deployment ID and a new deployment reuses the image SHA. The first pair rejoins and the new deployment receives fresh jobs. `test_same_deployment_rejoins_and_new_deployment_creates_jobs`, Task 3.
- An export reports ready but its object is absent, corrupted or owned by another project. Smoke fails with the export job ID and preserves the unrelated object. `test_ready_export_requires_its_own_decodable_object`, Task 3.
- Every enabled renderer is busy or one renderer stops responding. Waiting keeps its attempt count and reported capacity follows live endpoints. `test_renderer_profile_preserves_isolation` and capacity rehearsal, Tasks 4 and 6.
- A staging receipt belongs to another image, or post-deploy smoke fails after the candidate begins serving. The first case blocks deploy and the second marks the active revision as failed. `test_deploy_requires_exact_staging_receipt` and `test_failed_live_smoke_reports_active_revision`, Task 5.

## File map

| Area | Changes |
| --- | --- |
| Integration | Resolve current `origin/main` in the worker worktree. The known conflicts are `apps/web/components/hyperframes/LayerBoard.tsx`, `RevisionHistory.tsx` and `SavedVideos.tsx` in the same directory. |
| Deadline | Modify `apps/downloader/app/attempt_supervision.py`, `apps/downloader/app/worker.py` and `apps/downloader/tests/test_attempt_supervision.py`. |
| Smoke jobs | Add `apps/downloader/scripts/release_smoke.py`, `apps/downloader/scripts/fixtures/release-smoke-scene.json` and `apps/downloader/tests/test_release_smoke.py`. Extend `packages/hyperframes/test/layers.test.ts` to validate the fixture hash. |
| Staging and capacity | Modify `docker-compose.production.yml` and `deploy/docker-compose.coolify.yml`. Add `deploy/docker-compose.staging.yml` and `deploy/run-staging-check.sh`. Extend `.github/tests/test_coolify_deployment.py`. |
| Release | Modify `.github/workflows/coolify.yml`, `deploy/trigger.py`, `.github/tests/test_deploy_trigger.py` and `deploy/README.md`. |

## Task 1 — Integrate with current main

**Consumes** The existing `workerProgress`, retry and live layer editing interfaces.

**Produces** One integration commit containing both the upstream editor and the worker availability UI.

- [ ] Refresh the remote refs with `git fetch origin`. Run `git merge-tree --write-tree --name-only --no-messages origin/main HEAD` to identify the current conflicts.
- [ ] Run `git merge --no-commit origin/main`. Resolve the listed conflicts by combining upstream editor controls with the availability and timeout paths. A worker-only poll must update availability while preserving a pending local layer edit. An expired render must still offer the appropriate retry.
- [ ] Run `bun run test apps/web/test/HyperframeEditor.test.tsx apps/web/test/HyperframeLayerControls.test.tsx apps/web/test/HyperframeWorkspace.test.tsx apps/web/test/hyperframesLayers.test.ts apps/web/test/JobProgress.test.tsx apps/web/test/projectJobRetry.test.ts`. All editor, polling, and retry assertions should pass.
- [ ] Confirm `git diff --cached --check` is clean and `git ls-files -u` is empty. Record the merge with `git commit --no-edit`.

## Task 2 — Enforce the deadline during a stalled heartbeat

**Consumes** `supervise_attempt(target, args, timeout_sec, *, renew=None, cancelled=None) -> AttemptResult` and the existing PostgreSQL settlement and reaper functions.

**Produces** The same supervisor interface with a spawn-safe renewal callback. Add `_renew_claim(job: Job, kinds: tuple[str, ...], eligible: tuple[str, ...]) -> bool` in `worker.py` with its own connection. The lane still exposes `AttemptResult.reason` and `AttemptResult.stopped`.

- [ ] Add `test_stalled_renewal_preserves_cleanup_deadline`. Use a top-level renewal function that blocks for 19 seconds after the usual 10-second renewal interval. Give the job 11 seconds. Assert `result.reason == "timed_out"`, `result.stopped`, and `elapsed <= 26`. Confirm the renewal began and a later short job finishes.
- [ ] Run `uv run --locked pytest -q tests/test_attempt_supervision.py -k stalled_renewal`. The existing loop should exceed 26 seconds.
- [ ] Run one serial renewal process per attempt and have the supervisor check its status without blocking. Pass a picklable callback from `_supervise_job`. Guard heartbeat updates by job ID, owner, attempt, running state and the fixed deadline. Refresh readiness only while the claim is valid.
- [ ] Apply a single 15-second cleanup budget to the job, descendants and renewal process. Recycle the worker on unconfirmed cleanup before attempting a potentially blocked settlement. Settle confirmed outcomes with the existing functions and leave recovery to the reaper when the database is unavailable. Preserve job-correlated timeout and lease-loss logs.
- [ ] Extend the existing PostgreSQL supervision tests and run `uv run --locked pytest -q tests/test_attempt_supervision.py tests/test_worker.py tests/test_reaper.py tests/test_queue.py`. Assert that a later job is claimable, a stale attempt changes zero rows, and only one retry is scheduled after database recovery.
- [ ] Commit this task as `fix: enforce worker deadlines during stalled lease renewal`.

## Task 3 — Add the private release smoke command

**Consumes** `probe_asset` and `hyperframes_export`, the existing owner-scoped data model and the existing storage client. Both jobs use normal worker claims.

**Produces** `python -m scripts.release_smoke --revision SHA --deployment-id ID` in the downloader image. The script reads the dedicated `RELEASE_SMOKE_OWNER_ID`. Define `run_release_smoke(conn, storage, owner_id: UUID, revision: str, deployment_id: str, *, timeout_sec: float = 300) -> SmokeReport`. The report contains `revision`, `deployment_id`, `status` (`passed` or `failed`), `stage`, and `job_ids` keyed by `probe_asset` and `hyperframes_export`. Exit zero only on a passing report.

- [ ] Add `test_same_deployment_rejoins_and_new_deployment_creates_jobs`, `test_ready_export_requires_its_own_decodable_object` and `test_smoke_uses_one_five_minute_budget`. Assert a single job ID pair for a concurrent retry, a distinct pair for a new deployment of the same SHA, failure for missing or undecodable bytes, preservation of foreign artifacts, and bounded failure for a missing worker pool. A fresh busy worker counts as alive. Advance a controlled monotonic clock for the 300-second assertion.
- [ ] Run `uv run --locked pytest -q tests/test_release_smoke.py`. The command module should be missing.
- [ ] Use a deployment-keyed private receipt under the smoke owner in `hyperframe_requests` with a distinct `release-smoke` action. Keep the receipt independent of the transient project's cascade. Reserve the owned project and deterministic job IDs atomically, and reuse an active run.
- [ ] Generate a tiny H.264 input locally and enqueue the probe after its owned upload is available. Use a normalized HyperFrames scene fixture with zero external assets. Store the fixture checksum computed with `sha256(JSON.stringify(parseComposition(snapshot)))`, and assert it in `packages/hyperframes/test/layers.test.ts`.
- [ ] Verify recent capacity reports from both pools and require each job's success and its expected owned result. Download the export by its owned result key, verify its checksum and use FFmpeg to decode it. Use one monotonic 300-second budget across polling, downloads and decoder execution. Send stage and job ID events to stderr before each wait and put the final machine-readable report on stdout. This leaves a stage to diagnose if the external watchdog ends the command.
- [ ] Clean up the run's owned resources after jobs settle. Keep timed-out active fixtures in the receipt until recovery permits cleanup.
- [ ] Run the Python smoke tests and `bun run test packages/hyperframes/test/layers.test.ts`. All tests should pass, including the fixture checksum and the case where an output exists under an unrelated key.
- [ ] Commit this task as `feat: verify worker releases with private queue smoke jobs`.

## Task 4 — Add an isolated staging stack and optional renderer slots

**Consumes** The smoke command and its report from Task 3.

**Produces** `deploy/run-staging-check.sh REVISION PROJECT ENV_FILE` and a JSON report on stdout containing `revision`, `status`, the inspected `images` mapping and the nested `smoke` report from Task 3. Production exposes one renderer by default. Profiles `renderer-2` and `renderer-3` enable distinct private endpoints using the same image and limits.

- [ ] Add `test_renderer_profile_preserves_isolation` and `test_staging_projects_isolate_ports_network_and_volumes`. Assert that the default starts one renderer, all optional renderers use the same tagged image and private network, and staging resolves its own binds, network and volumes with zero public port bindings. Check the production Coolify network override for each replica.
- [ ] Run `uv run --no-project --with pyyaml==6.0.4 python -m unittest discover -s .github/tests -v`. The profile and staging config tests should fail.
- [ ] Add the optional services using a shared renderer definition. Update the Coolify overlay for every renderer. Set `HYPERFRAMES_RENDERER_URLS` to the distinct addresses enabled for each environment. Reuse the existing capacity reporting and database limit.
- [ ] Create the staging overlay with an independent Compose project network, volumes, bucket and smoke owner. Pass `RELEASE_SMOKE_OWNER_ID` to the media worker in both environments. Generate the staging owner and local credentials for the disposable stack, and supply a private offline fixture proxy config accepted by the source startup preflight. Keep the renderer on the private network.
- [ ] Implement the launcher using the release images. Check image revision labels, wait through migration and storage initialization, and invoke the smoke CLI inside the tagged worker container. Emit the validated report with the inspected image identities. Scope teardown to the staging project the launcher created.
- [ ] Run the deployment tests and `bun run test packages/db/test/workerJobs.test.ts`. The live-capacity assertions should distinguish busy, unavailable and free slots. Render the default, two-renderer and three-renderer Compose configurations with `docker compose config`. Start the default isolated Linux stack using the tagged images. The smoke report must show both jobs passing with the requested revision. A second isolated stack must resolve separate data and network resources.
- [ ] Commit this task as `feat: qualify HyperFrames capacity in isolated Compose staging`.

## Task 5 — Gate deployment on staging and live checks

**Consumes** The exact-revision staging report and the same private smoke CLI in the tagged release image.

**Produces** An obligatory `staging-smoke` job in `coolify.yml` before `deploy`, and `run_release_smoke(app_id: str, revision: str, deployment_id: str) -> dict[str, object]` in the privileged trigger.

- [ ] Add `test_deploy_requires_exact_staging_receipt` to reject absent, failed or mismatched revision evidence before deployment. Add `test_failed_live_smoke_reports_active_revision` and `test_trigger_waits_for_scoped_claimer_exit` to check a failing command, a hanging command and a waiting old worker. The trigger input tests must continue rejecting caller-supplied app IDs and commands.
- [ ] Run `uv run --no-project --with pyyaml==6.0.4 python -m unittest discover -s .github/tests -v`. The new deployment gate tests should fail.
- [ ] Add `staging-smoke` after `images` using the same workflow SHA and the isolated launcher. Upload the result within that workflow run. Require both jobs and matching successful evidence before the deploy job uses production credentials.
- [ ] Retain the fixed app and current-main check in `deploy/trigger.py`. For the migration transition, check the candidate after pulling its images, then drain only the app's old claimers. If deployment fails before the app switches, recover those same services on the prior image.
- [ ] Invoke the private CLI after migration and web liveness. Use fixed argv and enforce the five-minute budget inside the container with a bounded host wait. Report failure with the active revision and the last safe smoke stage. Keep the previous image available for operator-controlled restoration.
- [ ] Run the deployment tests. Assert that an integration ref can enter staging, the production runner rejects a superseded SHA, and a failed queue smoke marks the release failed even when web liveness passes.
- [ ] Document the smoke owner setup, installed trigger update, prior-image restore path and evidence in `deploy/README.md`.
- [ ] Commit this task as `ci: gate Coolify deploys on staging and worker verification`.

## Task 6 — Rehearse the release on Linux

**Consumes** The integrated commit, the tested images and the private staging launcher.

**Produces** Exact-revision Linux CI, smoke and recovery evidence plus measured renderer capacity for the existing Coolify host.

- [ ] Run full Ubuntu CI for the integrated SHA on an authorized Linux runner. Confirm green results for the TypeScript suite, type check, build, downloader tests, worker-image verification and MinIO storage tests.
- [ ] Seed a staging backup from the prior image with one saved asset and queued work. Apply `0009` through the normal migrator. Confirm queued work resumes and the asset remains readable. Restore the prior image on that retained staging database and bucket, and verify the same records. Record both image revisions and outcomes.
- [ ] Run the smoke check against each stopped worker pool separately. Confirm bounded failure with the stage and job IDs. Restore each pool. During separate active jobs, interrupt the Python worker and renderer and confirm one final artifact per job after recovery. Include the SIGTERM and stalled-database test results.
- [ ] Measure queue dwell, render duration, CPU, memory and web response times on representative clips at each safe renderer count. During three-way qualification, verify three overlapping exports, one waiting job with its attempt count intact, and the live count changing from free to busy and back. Record the proven count and host bottleneck if it is below three.
- [ ] Record the commit, image digests, enabled renderer count, smoke job IDs and recovery and restore results together. Use only the proven capacity in the candidate production configuration.
