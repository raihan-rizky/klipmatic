# Queue recovery, worker timeouts, and parallel processing

December 14, 2026 · Proposed design

## Intent

A clip creator waiting on **Kandidat klip** should see how many worker slots can take that stage and get a recovery action when the queue wait expires. Independent jobs should run in parallel with at most three active jobs per feature. Jobs that start need a finite time to finish. An operator should be able to follow a job from the queue through execution and retry using its ID.

The five-minute queue wait and retry apply to all stages on **Kandidat klip**. Both worker pools use the minute-by-minute recovery checks for their eligible waiting jobs. Execution limits cover every job type claimed by the Python media and generation worker and the HyperFrames render worker. The renderer's own browser and encoder limit is part of the same recovery flow.

## Approaches

| Approach | Behavior and tradeoff |
| --- | --- |
| Five-minute timeout with safe retry | The page offers a replacement for a stage that has waited too long. The user can recover, and a job that a worker has already claimed keeps running. This is the chosen queue behavior. |
| Informational wait notice | The page explains the delay and lets the original job continue. A creator still needs another recovery path if the workers stay unavailable. |
| Recover the original job each minute | Release expired claims when possible and give older eligible work a turn within its existing priority. The original job stays available to compatible workers. |
| One limit for all running jobs | The setup is simple. A five-minute execution cutoff would cut short currently supported work. The isolated renderer allows ten minutes, and some media transfers allow thirty. |
| Execution limits by job type | Keep the five-minute waiting deadline and give each worker job a fixed execution limit suited to its work. This is the proposed execution policy. |
| Three dedicated workers for every feature | The worker count is easy to inspect. Empty feature queues leave their capacity idle, and the count alone cannot enforce the limit during retries or overlap between worker versions. |
| Shared worker pools with a database limit | Workers can take any job they support. PostgreSQL enforces three active jobs per feature across instances and releases capacity along with the existing claim. This is the proposed parallel execution policy. |
| Estimate availability from active jobs | Subtract the number of active attempts from three. This is cheap and can show open places when the workers or their required resources are offline. |
| Report live, compatible worker capacity | Count ready execution slots that can take the current job type, including required shared resources. This requires idle worker health reports and gives the user a count grounded in current capacity. |

## Five-minute queue wait

Use PostgreSQL time in both worker pools and use the latest owned pipeline stage for the page. A wait begins at the most recent of job creation, entry into the current queued period, and the scheduled run time. Keep a scheduled retry countdown until the job is eligible. Start a fresh five-minute wait when a running attempt is requeued. Opening another tab or reloading uses the same deadline.

### Automatic recovery before the deadline

| Eligible wait | Action |
| --- | --- |
| Minutes 1, 2, 3, and 4 | Check that the original job is still eligible and waiting. Let the compatible worker pool recover expired claims and their capacity, then give older eligible jobs first claim within their priority. |
| Minute 5 | Show the queue timeout and offer **Coba lagi** on **Kandidat klip**. |

Run the checkpoints on the server, even when the page is closed. Use the independent worker recovery loop and a bounded pass in each pool. Recheck lease expiry at the point of recovery. A waiting job keeps its existing ID, priority, scheduled delay, and attempt count. A claim or a newer stage ends its waiting checkpoints. When no compatible worker can act, the page still moves toward the same deadline using server time.

Store the last processed minute against the current queue period so competing workers and page reloads cannot repeat a recovery pass for that job at the same minute. Record the latest due checkpoint once when workers come back after an outage. Status reads may show elapsed minutes even when the recovery pass is still pending.

### At five minutes

```text
Proses terhenti
Waktu tunggu antrean habis.
[Coba lagi]
```

Return the deadline and recovery eligibility in the status response. The status route keeps the job's underlying queued state available to workers while the page shows the timeout. Keep checking at a slower rate in the timeout state so a late claim or a newer stage can refresh the page. Bound each status request and show the existing connection error treatment if status cannot be checked.

On **Coba lagi**, use the existing owner-scoped retry transaction. Lock the original job before the project and check the deadline, current stage, and source again. If the original is still queued and overdue, retire it with `QUEUE_WAIT_TIMEOUT` and create or return a single replacement for the same stage. Preserve the original attempt in the job history. If a worker has started the original or a newer stage has advanced, return the current conflict response and refresh the page. Treat a queue-wait retry and a request to recover an expired execution attempt as distinct operations. An ordinary failed job continues to use its existing retry rules.

## Parallel workers

For the concurrency limit, a feature means one of the twelve queued job types in the execution limits table. Ingest, transcription, and highlight analysis each have their own three places, for example. The cap applies across all users and worker instances that share the database. Different features can each reach three if their workers and shared resources have room.

Reserve a feature place and claim the job atomically in PostgreSQL. Serialize capacity reservations per feature so two workers cannot take the last place. A full feature leaves its remaining jobs queued with their original eligibility time, and workers can pick another supported feature. Claim in priority order, then oldest eligible first within the same priority. Waiting for capacity spends neither a processing attempt nor any of the execution deadline.

Release capacity once the current attempt finishes or its cleanup and ownership recovery settle. Count a timed-out attempt during its cleanup window so reclaiming it cannot briefly create a fourth running job. Use the claim's owner and attempt number to release capacity, so a late completion or retried request cannot free a place belonging to a newer attempt. Enforce the same reservation rule on both claimers and account for existing running jobs when enabling it.

Both worker services can run multiple independent attempts. Give each attempt its own execution and database context, temporary files, and timeout. Preserve existing stage prerequisites and ownership rules when several jobs use the same project or source. Keep each renderer instance single-session and let the coordinator use distinct available renderer instances for parallel renders. Apply the existing browser, storage, and host resource limits before admitting more work. If renderer or browser capacity is temporarily full, leave the job available for a later claim with its original queue age and attempt count.

## Worker availability in the queue

Show the number of available worker slots beside the current waiting status on **Kandidat klip** and the existing HyperFrames generation and render progress views. Count available execution slots for the current stage, since one worker instance can run several jobs.

```text
Menunggu giliran…
2 slot worker tersedia
```

When the compatible slots or feature places are full, show **0 slot worker tersedia · Semua slot terpakai**. When live capacity confirms that the stage has no ready worker or required resource, show **0 slot worker tersedia · Worker tahap ini belum siap**. During initial measurement or after the status snapshot goes stale, show **Ketersediaan worker belum diketahui**.

Both pools report their supported job types and readiness while idle and while active. Proposed reporting is every ten seconds, with a thirty-second expiry. Count only fresh and idle slots that can claim this feature, account for required browser or renderer capacity without double-counting a shared instance, and cap the result at the free places out of three for this job type. A slot in timeout cleanup remains occupied. A job adds no capacity simply by reaching a recovery checkpoint.

Return the numeric count, availability state, and observation time through the existing owner-checked status response. Return aggregate capacity fields for the stage. Keep worker identities and other users' jobs in the private operational data. Refresh the number with the current queue polling and age out an old value if the poll fails. Actual assignments continue through the atomic claim.

## Execution limits

| Job type | Proposed maximum per attempt |
| --- | --- |
| `ingest`, `fetch_segments`, `prepare_thumbnails`, `render_previews` | 45 minutes, including source setup and media transfer |
| `probe_asset` | 10 minutes |
| `transcribe` | 30 minutes |
| `analyze` | 15 minutes |
| `hyperframes_generate`, `hyperframes_layers` | 20 minutes |
| `hyperframes_validate`, `hyperframes_render`, `hyperframes_export` | 15 minutes, including coordinator storage and validation |
| Isolated HyperFrames browser and encoder | 10 minutes within the coordinator limit |

Record a fixed attempt deadline at claim time, independent of any heartbeat. Use the database clock for claiming and checking ownership, and a monotonic clock for worker execution. Keep existing tighter operation timeouts. Record worker loss separately from reaching the execution limit. Use a nullable deadline during the transition so old claims can finish or recover through their existing leases.

Give the Python worker a stoppable execution boundary around each claimed job. Give the render coordinator an execution deadline covering storage, renderer requests, and results. Pass cancellation into the renderer and its browser and encoder cleanup. After a deadline, stop or isolate the attempt and allow at most 15 seconds for cleanup before releasing or replacing its execution process. Use independent recovery checks so a hung job cannot prevent its own deadline from being handled, and a surviving worker can recover an expired claim in its queue.

Use each worker's existing ownership and attempt checks when recording progress and publishing results. Guard those writes against an expired deadline. Use attempt-scoped staging or verified content-addressed objects for uploads so late writes and cleanup cannot replace a published result. Settle a timeout as `JOB_EXECUTION_TIMEOUT` through the existing retry policy and attempt cap. On exhaustion, settle the related candidate stage, uploaded asset, HyperFrames revision, layer run, or export as appropriate. Preserve already committed candidates, ready layers, and saved exports.

The owner-facing clip and HyperFrames status surfaces report an expired execution attempt as a timeout even when its worker is unavailable. If the user requests recovery before a worker has settled it, first recheck the fixed deadline and settle the expired claim inside the existing owner-scoped retry operation. If automatic attempts remain, return the normal requeued attempt with its scheduled delay. If the attempt cap is reached, use the existing manual retry action for that stage or HyperFrames item. A worker settling the same job and a user recovering it must reach one authoritative outcome.

## Logs

Extend the current structured event logs. Record the elapsed minute, recovery outcome, active job count, available worker slots, and feature limit once per queue checkpoint. Distinguish a full feature from an unavailable shared resource using observed capacity. The web app records a queue wait timeout with rate limiting per job and queue period. It records accepted, rejected, and repeated manual retry requests with the original job ID and replacement ID when available. Record time spent waiting when a worker claims a job.

Both workers log claims, starts, execution timeouts, lease loss, retry scheduling, and final outcomes. The renderer reports its own timeout and cleanup result using the coordinator's job ID and attempt. Include service, worker ID when applicable, project and job IDs, job type, attempt, phase, elapsed and configured limit, status or reason code, and the next eligible retry time when available. Log a bounded worker startup, claim, or recovery error when it blocks processing. Reuse redaction and field allowlists, and restrict job diagnostics to structured values. Keep regular polling and heartbeat chatter out of the timeout stream.

## Acceptance

- Keep the waiting state through 4 minutes 59 seconds, show timeout at 5 minutes, and preserve the deadline on reload. Advance the clock past a scheduled retry and check that its five-minute window begins at eligibility.
- Advance through minutes 1 to 4 with two recovery loops and no page open. Verify one recovery result per minute, that a compatible worker can reclaim capacity from an expired attempt, and that oldest-ready selection respects priority. Check that pickup ends the checkpoints and a missed checkpoint preserves the original deadline.
- Start more than three competing workers across separate database connections. Hold three jobs of one feature running and verify that a fourth waits without spending an attempt. Run three jobs of a second feature at the same time with sufficient worker capacity. Release or expire a place and verify one waiting job advances, including during a race with cleanup and a late completion.
- Exercise separate local execution contexts and multiple isolated renderer instances. Check that a busy shared resource preserves the queued job's age and attempt count and does not prevent an unrelated supported feature from running.
- Verify the displayed count as a worker joins, becomes busy, frees a slot, and stops reporting. Check the three-place cap, a resource that is shared by several workers, no ready workers, and an expired status snapshot. Confirm the response contains only aggregate availability for an owned job's stage.
- Click **Coba lagi** from two tabs as a worker claims the old job. Assert exactly one active attempt, correct ownership, correct retry history, and valid recovery when a worker wins the race.
- Force blocked Python and HyperFrames attempts to exceed short test deadlines. Verify cancellation and cleanup, successful pickup of the next job, correct retry state, and rejection of late writes from an expired attempt. Cross a deadline while sending heartbeats and test the existing recovery path for older claims.
- Take a worker offline while it owns a job. Verify that the status surface reports the deadline and retry settles once when the user and a recovering worker act at the same time.
- Confirm that successful jobs representative of long media and render work can run past five minutes within their execution limits. Cover a terminal timeout, retained ready layers, and a saved export.
- Follow one job ID across the queue, worker, renderer, and retry logs. Verify bounded event volume and redaction with fixtures containing sensitive inputs.

The builder can choose the supervisor primitives, the exact policy and log module boundaries, and the storage mechanism for a per-attempt deadline. The behaviors above define the contract they must preserve.
