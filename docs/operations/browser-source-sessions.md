# Browser source sessions

Each uncached video attempt creates a clean Chrome profile and a new sticky proxy lease. The worker closes Chrome and MCP after collecting cookies and the user agent. The extractor uses that context and the same verified relay to resolve the media URLs and headers. The worker closes the relay before transferring media directly from the VPS. FFmpeg receives private loopback range endpoints. Signed URLs, cookies and credentials never enter job payloads, public status, object metadata or command-line arguments.

A direct 403, expired handoff or transient network failure returns to the queue. There are three attempts total, with 60 and 300 second delays and any longer Retry-After. Each attempt has at most two primary lease allocations within one 120-second bootstrap. A confirmed proxy transport failure during the neutral egress check can use the spare lease after the browser and relay close. Browser errors with unclear provenance end bootstrap. The worker fixes the route before source navigation and keeps it for the session. The worker excludes verified egress from earlier allocations, earlier attempts for the same job, and the last lease on the worker. Proxy authentication and configuration failures and unavailable or private sources stop immediately. Manual retry creates one owned replacement job and preserves history.

Use `source.bootstrap.retry`, `job.retry_scheduled`, and `job.failed` to trace failures by job ID and attempt. The `phase`, `reason`, `http_status`, and `response_from` fields distinguish a proxy CONNECT refusal, an egress-probe response, and a source response. A resource limit hit during an attempt records its specific reason, such as `MEMORY_LIMIT`.

A fatal transfer error stops both FFmpeg inputs. The worker keeps the first error and its `Retry-After` for the queue decision.

## Runtime and configuration

The worker image includes Node 24.23.0, Chrome 159.0.8154.59 (archive SHA256 in `browser-runtime/runtime-lock.json`), Chrome DevTools MCP 1.16.0, proxy-chain 3.0.4, youtubei.js 14.0.0, undici 6.29.2, Deno 2.9.4 and locked Python dependencies. Production runs `uv run --no-sync`; it installs nothing on startup. Chrome automation uses MCP only. No debugging port is published.

Store the account configuration on the worker host in a regular mode-0600 file owned by the container's operator. Production defaults to `/root/.config/klipmatic/cliproxy-session.json`. To override it, set `CLIPROXY_SESSION_CONFIG_HOST_PATH` to the file's absolute path in the deployment environment. Compose binds it read-only at `/run/secrets/cliproxy-session.json` and refuses to create a missing host path. Keep the file out of logs, repository variables, issues and PRs.

Development Compose defaults to the ignored `output/deployment/cliproxy-session.json` path and accepts the same host-path override. Rebuild the worker image after changes to browser helper code or locked dependencies. The app, scripts, tests and packages mount separately so the pinned Node dependencies stay visible.

For CLIProxy the JSON keys are `host`, `port`, `usernameTemplate`, `password`, `fingerprintKey`, `ttlSeconds`, and `egressUrl`. Obtain the account's actual sticky username format through CLIProxy's generator. `usernameTemplate` contains exactly one `{session}` placeholder. The verified account uses eight hexadecimal session characters and a 30 minute TTL. Keep the random fingerprint key stable across worker restarts so exclusion history remains comparable. The egress URL must use HTTPS; HTTP is accepted only for the loopback test fixture. Do not guess account suffixes or replace this file with a global HTTP_PROXY.

If `allocate_proxy` reports `PROXY_UNAVAILABLE` after CONNECT 200, check that the tunnel completes TLS and returns JSON with an `ip` field. Compare direct and proxied HTTPS to the configured endpoint. Validate any replacement in a disposable worker with the same sticky proxy, browser verification, and the exact media range. A 403 with `phase=downloading` and `response_from=source` comes from the direct media request and follows the worker's queue retry policy.

`SOURCE_SESSION_MODE=always` is the sole supported mode. The worker checks config permissions/shape, pinned binaries/dependencies and capacity before connecting to the job database. Missing or invalid configuration prevents job claims, including local/cache jobs. Fix the configuration before restarting; no automatic direct-source fallback exists. Worker proxy settings do not apply to database, storage or AI clients.

Chrome runs as root in the existing container and requires `BROWSER_ALLOW_NO_SANDBOX=1`. Compose restricts the container with dropped capabilities, no-new-privileges, a PID limit and a 2 GiB memory limit; it does not expose CDP. A future non-root sandbox setup requires its own runtime verification.

## Capacity and lifecycle

The queue defaults to three active jobs per type across the worker fleet. Override a specific type through the operator database connection. Use the existing `job.claimed` log field `queue_wait_ms` to compare queue wait before and after tuning.

~~~sql
insert into worker_job_limits (job_type, max_active) values ('render_candidate_preview', 4)
on conflict (job_type) do update set max_active = excluded.max_active;
~~~

Removing the override restores the default. Lowering a limit lets active work finish and delays new claims until capacity is available. `PREVIEW_WARMUP_COUNT` sets how many ranked candidates to prepare in advance for each new analysis. It defaults to two and accepts 0–10. Pressing Play prioritizes that candidate's queued preview.

Bootstrap has a 120-second deadline. The worker sends a heartbeat every 5 seconds, with a supported maximum of 15 seconds. The per-attempt ceilings are 32 MiB for the profile, 512 MiB for staging, and 1.5 GiB of proportional set size (PSS) across owned processes. PSS uses `/proc/<pid>/smaps_rollup` to apportion shared pages. Docker enforces a hard 2 GiB ceiling for the container.

Before claiming or starting a source job, the worker requires at least 950 MiB of usable memory and 1 GiB of disk reserve plus the profile and staging budgets. A claim that loses capacity before bootstrap returns to the queue with its original readiness time and attempt budget. The project shows actual available slots and offers **Coba lagi** after five minutes of eligible waiting. The scheduler caps each feature at three active jobs, subject to the worker's capacity.

`source.memory.limit` records a confirmed PSS overage. The worker stops the owned session and the job fails with `RESOURCE_LIMIT` and `MEMORY_LIMIT`. `source.memory.sample` records transitions into a partial sample and back to a complete sample. Three consecutive partial samples stop the session with `INTERNAL` and `BROWSER_UNAVAILABLE`, which uses the existing bounded retries. Use the job ID, attempt, and phase to connect these events with the queue decision. The memory fields are `session_pss_bytes`, `session_pss_limit_bytes`, `cgroup_memory_bytes`, and `cgroup_memory_limit_bytes`.

Media deadlines leave a 60-second margin before the sticky lease expires. The worker checks a batch's staging estimate before allocating a lease.

YouTube video format resolution has a 150-second deadline. Socket inactivity still times out within 15 seconds, and the preview dialog keeps its five-minute waiting window.

Before a rollout, verify free disk is at least `max(3 GiB, measured pull/unpack + staging + reserve)` and keep at least 1 GiB free throughout operation. A small canary does not prove full-video capacity or the maximum source duration. Do not delete unrelated images, volumes or workloads to make a build pass. Build production artifacts in CI or a Linux development host with sufficient capacity.

Session cleanup uses manifests with exact process start identities and directory ownership checks; it refuses symlinks and unrelated directories. A cleanup failure prevents the next browser launch. Before manual cleanup, verify the resolved path is under the intended source-session root and that the manifest owner is no longer live. Do not delete a personal Chrome profile or reuse a PID by name.

## Verification and CI/CD

CI installs the helper with `npm ci`, runs its Node tests, locked Python tests, TypeScript tests/types/build and deployment workflow tests. The worker-image job builds the default Dockerfile, then runs real Chrome MCP against an authenticated loopback proxy and generated test media in a network-disabled disposable container. It verifies decodable audio/video, closure before direct transfer and cleanup. Production credentials are never available to this test. The existing nine-image build and deployment workflow still deploy only a commit whose entire CI workflow passed.

### 711Proxy as the primary provider

Use a separate private JSON file with exactly five keys. Set `provider` to `711proxy`, keep the existing `fingerprintKey` and HTTPS `egressUrl`, and supply `ttlSeconds` and `gatewayIps` as described below. Select that file with `CLIPROXY_SESSION_CONFIG_HOST_PATH`. The worker requests one sticky address directly from 711Proxy per session. It requires an HTTPS source and stops on allocation or verification failure. Keep the previous file available for rollback.

### Optional 711Proxy standby

The worker reads `fallback711Proxy` only from the private session file. Omit it or set `enabled` to `false` to use the primary alone. Enabling it requires `provider` set to `711proxy`, `enabled` set to `true`, `ttlSeconds` in whole minutes from 300 to 10800 seconds, and `gatewayIps` containing the public IPv4 addresses independently confirmed for the account. Add the worker's exclusive outgoing IPv4 to the provider whitelist. Use an HTTPS egress verifier and HTTPS sources.

The Asia Residential GB API uses one IP-authenticated HTTP GET on port 8089 for a single sticky address, with early rotation disabled. The request carries only public allocation parameters. HTTP leaves the allocation response unauthenticated. Check gateway addresses independently before configuring them. The worker accepts a single pinned IPv4 address with an unprivileged port and uses credential-free CONNECT with TLS verification at the destination.

Only a confirmed transport failure during primary verification can select the standby, once, before navigation. A healthy primary consumes zero standby allocations. Authentication failures, cooldowns, TLS errors and ambiguous responses end route selection. [711Proxy API](https://docs.711proxy.com/proxies/proxy-configuration-parameters/api-url)

Nightly checks source metadata. Set the Actions secret `CLIPROXY_TEST_SESSION_JSON` to a dedicated test configuration to run the canary in the pinned worker image. Missing configuration reports `PROXY_CONFIG` before network access. Keep production credentials on the worker host. The media verifier below runs separately over the existing authorized SSH path.

For a real source, use a disposable instance of the candidate worker image with the same private config mount and outbound network as deployment. Mount a private, disk-backed directory at `/scratch` with at least 1 GiB plus 544 MiB free. The worker checks this filesystem before it creates a session. A small `/tmp` tmpfs can hold runtime caches. Do not attach a production database or job queue.

```sh
SOURCE_SESSION_ROOT=/scratch/sessions uv run --no-sync python -m scripts.verify_source_download \
  --url 'https://www.youtube.com/watch?v=srREmJr8BwI' \
  --report /scratch/media-report.json --audio-seconds 5 --segment-seconds 1 \
  --history-file /scratch/verifier-history.json
```

The verifier makes one attempt per invocation and stores only private egress fingerprints in its mode-0600 history. Reuse that history for subsequent controlled checks. It verifies Chrome has stopped before extraction and that the relay stops before media transfer. For an existing candidate, use `--video-only --segment-start START --segment-seconds DURATION`. The video canary accepts up to 120 seconds and its sample includes audio. The report includes the requested range, media hashes, decoded durations, HTTP status counts, consumed direct body bytes, and resource peaks. FFmpeg may read more source bytes than the output duration requires. Exit 0 requires decoded media and complete cleanup. Respect the source backoff before repeating a failed check.

For deterministic image verification, run `uv run --no-sync python -m scripts.verify_worker_image --report /scratch/image-report.json` in a disposable, network-disabled container. Confirm `ok`, `memory_sampling.chrome_mcp_pss_complete`, decodable fixture media, and complete cleanup. The report includes the longest check in `memory_sampling.max_check_ms`. For the live source check, start a fresh analysis with empty source and transcript caches in isolated staging, then play a generated candidate in the browser.

## Rollout and rollback

Deployment, pushes and production job replay require explicit authorization. Before requesting it, retain the candidate source/image identity, CI result, additive migration 0007 upgrade proof, actual-source report and capacity measurement. Migration 0007 preserves history and introduces private retry/session state and immutable precision-transcript pointers. Existing source URLs, HTTPS hostnames and IP/port endpoints remain unchanged.

Once authorized, deploy the tested image SHA and private mount together, then run only the approved verification flow. Check real media, finite retries, single continuations, safe project recovery and resource cleanup. If a gate fails, restore the previous image SHA and its prior configuration together; retain additive database columns/history. Do not reverse migration 0007 destructively or delete object storage. A failed old job is not automatically replayed: the owned project recovery action explicitly creates its replacement.
