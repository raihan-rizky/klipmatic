# Browser source sessions

Each uncached video attempt creates a clean Chrome profile and a new CLIProxy sticky lease. Source metadata, captions and media resolution share that identity. The worker resolves private media URLs and required headers, closes Chrome/MCP/the relay, then transfers media directly over the VPS connection. FFmpeg receives only private loopback range endpoints. Signed URLs, cookies and credentials never enter job payloads, public status, object metadata or command-line arguments.

A direct 403, expired handoff or transient network failure returns to the queue. There are three attempts total, with 60 and 300 second delays and any longer Retry-After. Each attempt allocates at most two leases while excluding prior job egress and the worker's last egress. Proxy authentication/configuration and unavailable/private source failures stop immediately. Manual retry creates one owned replacement job and preserves history.

## Runtime and configuration

The worker image includes Node 24.23.0, Chrome 159.0.8154.59 (archive SHA256 in `browser-runtime/runtime-lock.json`), Chrome DevTools MCP 1.16.0, proxy-chain 3.0.4, youtubei.js 14.0.0, undici 6.29.2, Deno 2.9.4 and locked Python dependencies. Production runs `uv run --no-sync`; it installs nothing on startup. Chrome automation uses MCP only. No debugging port is published.

Store the account configuration on the worker host in a regular mode-0600 file owned by the container's operator. Production defaults to `/root/.config/klipmatic/cliproxy-session.json`. To override it, set `CLIPROXY_SESSION_CONFIG_HOST_PATH` to the file's absolute path in the deployment environment. Compose binds it read-only at `/run/secrets/cliproxy-session.json` and refuses to create a missing host path. Keep the file out of logs, repository variables, issues and PRs.

Development Compose defaults to the ignored `output/deployment/cliproxy-session.json` path and accepts the same host-path override. Rebuild the worker image after changes to browser helper code or locked dependencies. The app, scripts, tests and packages mount separately so the pinned Node dependencies stay visible.

The JSON keys are `host`, `port`, `usernameTemplate`, `password`, `fingerprintKey`, `ttlSeconds`, and `egressUrl`. Obtain the account's actual sticky username format through CLIProxy's generator. `usernameTemplate` contains exactly one `{session}` placeholder. The verified account uses eight hexadecimal session characters and a 30 minute TTL. Keep the random fingerprint key stable across worker restarts so exclusion history remains comparable. The egress URL must use HTTPS; HTTP is accepted only for the loopback test fixture. Do not guess account suffixes or replace this file with a global HTTP_PROXY.

`SOURCE_SESSION_MODE=always` is the sole supported mode. The worker checks config permissions/shape, pinned binaries/dependencies and capacity before connecting to the job database. Missing or invalid configuration prevents job claims, including local/cache jobs. Fix the configuration before restarting; no automatic direct-source fallback exists. Worker proxy settings do not apply to database, storage or AI clients.

Chrome runs as root in the existing container and requires `BROWSER_ALLOW_NO_SANDBOX=1`. Compose restricts the container with dropped capabilities, no-new-privileges, a PID limit and a 2 GiB memory limit; it does not expose CDP. A future non-root sandbox setup requires its own runtime verification.

## Capacity and lifecycle

The worker supervises one browser at a time. Bootstrap is limited to 120 seconds; heartbeats run every 5 seconds (maximum allowed 15). Per attempt ceilings are 32 MiB profile, 512 MiB staging and 1.5 GiB summed owned-process RSS. At least 950 MiB available memory and `1 GiB reserve + profile/staging budgets` of disk are required before allocation. The runtime continuously checks actual usage and deadlines. Media deadlines remain shorter than the sticky TTL with a 60 second margin. Large batches are rejected before allocating a lease when their staging estimate exceeds the quota.

Before a rollout, verify free disk is at least `max(3 GiB, measured pull/unpack + staging + reserve)` and keep at least 1 GiB free throughout operation. A small canary does not prove full-video capacity or the maximum source duration. Do not delete unrelated images, volumes or workloads to make a build pass. Build production artifacts in CI or a Linux development host with sufficient capacity.

Session cleanup uses manifests with exact process start identities and directory ownership checks; it refuses symlinks and unrelated directories. A cleanup failure prevents the next browser launch. Before manual cleanup, verify the resolved path is under the intended source-session root and that the manifest owner is no longer live. Do not delete a personal Chrome profile or reuse a PID by name.

## Verification and CI/CD

CI installs the helper with `npm ci`, runs its Node tests, locked Python tests, TypeScript tests/types/build and deployment workflow tests. The worker-image job builds the default Dockerfile, then runs real Chrome MCP against an authenticated loopback proxy and generated test media in a network-disabled disposable container. It verifies decodable audio/video, closure before direct transfer and cleanup. Production credentials are never available to this test. The existing nine-image build and deployment workflow still deploy only a commit whose entire CI workflow passed.

Nightly checks source metadata. Set the Actions secret `CLIPROXY_TEST_SESSION_JSON` to a dedicated test configuration to run the canary in the pinned worker image. Missing configuration reports `PROXY_CONFIG` before network access. Keep production credentials on the worker host. The media verifier below runs separately over the existing authorized SSH path.

For a real source, use a disposable instance of the candidate worker image with the same private config mount and outbound network as deployment, plus a writable private scratch directory. Do not attach a production database or job queue. Run:

```sh
uv run --no-sync python -m scripts.verify_source_download \
  --url 'https://www.youtube.com/watch?v=srREmJr8BwI' \
  --report /scratch/media-report.json --audio-seconds 5 --segment-seconds 1 \
  --history-file /scratch/verifier-history.json
```

The verifier makes one attempt per invocation and stores only private egress fingerprints in its mode-0600 history. Reuse that history for subsequent controlled checks. It resolves audio and video before closing the source session, then decodes both samples. Exit 0 requires media, lifecycle and cleanup checks to pass. The report contains only hashes, durations, HTTP status counts, consumed direct body bytes and resource peaks. Sample duration bounds output, not total CDN traffic. Treat any failure as a failed gate; do not reinterpret metadata success as a pass or repeatedly run the verifier without respecting source backoff.

For deterministic image verification, run `uv run --no-sync python -m scripts.verify_worker_image --report /scratch/image-report.json` in a disposable, network-disabled container. This report is explicitly marked as a fixture and does not establish YouTube availability.

## Rollout and rollback

Deployment, pushes and production job replay require explicit authorization. Before requesting it, retain the candidate source/image identity, CI result, additive migration 0007 upgrade proof, actual-source report and capacity measurement. Migration 0007 preserves history and introduces private retry/session state and immutable precision-transcript pointers. Existing source URLs, HTTPS hostnames and IP/port endpoints remain unchanged.

Once authorized, deploy the tested image SHA and private mount together, then run only the approved verification flow. Check real media, finite retries, single continuations, safe project recovery and resource cleanup. If a gate fails, restore the previous image SHA and its prior configuration together; retain additive database columns/history. Do not reverse migration 0007 destructively or delete object storage. A failed old job is not automatically replayed: the owned project recovery action explicitly creates its replacement.
