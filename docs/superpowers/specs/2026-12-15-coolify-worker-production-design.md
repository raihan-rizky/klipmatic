# Production readiness for Klipmatic workers on Coolify

Draft for approval · 15 December 2026

## Outcome

Release the clip queue and HyperFrames worker changes on the existing self-hosted Coolify setup after a Linux staging rehearsal. A slow database heartbeat must leave the worker able to stop an expired process. The release check must prove that the workers can finish actual queued work and return a playable video.

The existing queue contract applies. At one-minute intervals during minutes 1–4, the queue checks for recoverable work. After five minutes of eligible waiting, **Kandidat klip** offers **Coba lagi** for the queued stage. The owner sees compatible, available worker slots. PostgreSQL admits at most three active attempts per job type across all worker instances. Execution limits still depend on job type and have a 15-second cleanup allowance. [Approved worker design](2026-12-14-worker-job-timeouts-design.md)

## Approaches

| Approach | Operational consequence |
| --- | --- |
| **Existing Coolify setup first, chosen by the user** | Reuse the current deployment path, private renderer network, PostgreSQL and MinIO. Add distinct HyperFrames renderer instances on the same stack when the host has demonstrated capacity. CPU and memory remain shared with the rest of the application. |
| Dedicated renderer capacity from the first release | Run HyperFrames renderers on separate infrastructure to isolate render load. This adds service routing, storage access and another deployment to operate. Return to this choice if the current setup cannot sustain the required capacity. |

The proposed release scope covers branch integration, worker deadline enforcement, a private deploy check, and capacity verification.

## Integrate the worker branch

Bring the latest `origin/main` into the worker integration branch. Retain live trimming and scoped editor changes alongside the queue status, retry controls and worker availability. At design time, the merge check found conflicts in `LayerBoard.tsx`, `RevisionHistory.tsx` and `SavedVideos.tsx`.

Verify the integrated candidate with full Ubuntu CI, including the downloader suite, worker-image verification, storage tests, TypeScript tests, type checking and build. Run the staging smoke check on the exact image revision and record that revision with the results. The workflow starts from a successful push to `main`. Use a separate integration ref for qualification and require staging evidence for the image revision before the production deploy job runs. Keep the production trigger restricted to the tested `main` revision.

## Enforce execution deadlines independently

The Python supervisor currently runs its lease renewal callback inside the same loop that checks the monotonic deadline. A blocked heartbeat can hold that loop past the deadline and cleanup window. Keep the fixed deadline and attempt ownership in PostgreSQL. Run the local watchdog independently of database and capacity-reporting I/O, so it can terminate the job subprocess and its descendants when the deadline expires or the lease is lost. Keep at most one outstanding renewal per lane, keep its connection separate from the attempt, and bound resource use and cancellation even when a database call stalls.

Use the existing timeout and retry decisions. Disable the lane while cleaning up. If cleanup cannot be confirmed in the 15-second window, keep that lane unavailable and recycle its execution process or container. A stale attempt must be unable to renew ownership, change final status or publish a result. After PostgreSQL becomes reachable, the owning worker or the existing recovery loop settles the outcome once. Logs should distinguish execution timeout, lost lease and failed cleanup, and correlate them by job ID, attempt and worker.

A regression test will stall renewal longer than the configured deadline and cleanup window. It must show that the child stops within the allowance, the lane can take a later job after recovery, and the stale attempt cannot publish a second result.

## Verify the release through the private deploy path

Use the public `/api/health` check for web and database liveness. Extend the existing authenticated Coolify deploy path with a bounded smoke run after migration, storage initialization and worker startup. Use the same gate in staging and production for this feature. Check that both worker pools are reporting fresh capacity. A busy worker counts as alive, and the smoke jobs establish that work can actually finish.

- Enqueue a small checked-in or generated video fixture through the Python asset probe job. Verify that the owned fixture becomes ready with valid media metadata.
- Enqueue a small HyperFrames export using a deterministic fixture. Verify the finished artifact through the configured object store and confirm that the MP4 decodes.
- Scope each smoke run to a dedicated test project and storage prefix. Rejoin an active run when the check is retried for the same deployment. A new deployment starts a fresh run. Correlate results by tested commit, deployment and job ID, and restrict cleanup to that run's fixtures. Use ordinary queue claims and the existing worker and renderer limits.
- Give the smoke run a five-minute budget after startup. A missing worker, a failed job, a missing or invalid artifact, or a budget expiry fails release verification with the failed stage and its job IDs.

Coolify can serve the candidate while the post-deploy smoke runs. If the smoke fails, mark the release as failed and report the active revision. Keep the last verified image available so an operator can restore it through the authorized deployment path. Rehearse that restore in staging with migration `0009` already applied and with queued jobs and saved results present. During the upgrade, drain the old claimers before the new claimers start. Record the migration and restore outcomes with the release evidence.

## Prove capacity on Coolify

Keep a single HyperFrames renderer as the baseline. In staging, use the same renderer image and resource limits with three distinct private endpoints. Wire them through the existing `HYPERFRAMES_RENDERER_URLS` configuration. Reuse the existing network isolation and expose capacity through the existing worker availability status.

Staging can run as a separate Coolify application or an operator-run Compose project using the same release images, resource limits and smoke command. It uses its own database, storage bucket, workers and network. Use this separate path for testing an integration revision or restoring an earlier image. Check available capacity before putting staging load on the existing Coolify host.

Use representative clips in addition to the small release fixtures. Record queue dwell, render duration, renderer memory and CPU use, and web responsiveness at one, two and three active exports, stopping at the host's safe limit. Three concurrent exports qualify the three-slot configuration. If the existing host sustains one or two, a release may use the proven count once the other gates pass. Report the measured bottleneck and raise the capacity decision separately if three slots are needed on that host.

## Staging acceptance

1. Reproduce the stalled-heartbeat case on Linux. Confirm bounded cleanup and retry after database recovery. Restart a worker and a renderer during separate runs and verify one published result for each job.
2. In the qualified configuration, observe real HyperFrames exports overlapping up to the enabled count. An extra export stays queued with its attempt count intact until a slot opens. Check the three-job ceiling across claimers in Linux CI and verify three overlapping real exports before enabling three slots. Check that worker availability follows free, busy and unavailable renderer states.
3. Observe a smoke run finish both jobs, then stop each worker pool separately and show that the same check fails in each case. Verify job-correlated logs and fixture cleanup.
4. Complete the saved project upgrade and previous-image restore rehearsal. Run the integrated Linux CI and collect the outcomes needed for a release decision.

The builder can choose the watchdog I/O mechanism, the fixture creation path within the existing owner-scoped data model, and the Compose mechanism for the optional renderer instances. These choices must satisfy the same time, ownership, capacity and deployment checks.
