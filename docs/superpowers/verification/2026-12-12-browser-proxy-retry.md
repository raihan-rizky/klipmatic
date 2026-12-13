# Klipmatic source recovery verification

Verified on 12–13 December 2026 in the `codex/fresh-browser-proxy-retry` worktree. The user selected VPS-direct transfer and authorized isolated checks on `pos-vps` after cleanup. Test containers used separate names, resource limits and private scratch storage. Database tests used a disposable PostgreSQL instance with tmpfs data. The storage suite used a separate internal MinIO fixture.

## Original source

Three single-attempt operator checks used YouTube video `srREmJr8BwI`, the worker network, an isolated Chrome DevTools MCP session, and the account's read-only CLIProxy configuration. The checks shared private exclusion history and respected the queue's 60 and 300 second minimum delays. The account runs used a closed local address as the ambient proxy to detect accidental inheritance. All three checks verified the lease and closed browser and relay before direct access. Each ended with zero owned processes and zero session directories.

| Check | Direct HTTP responses | Consumed body bytes | Result |
| --- | --- | ---: | --- |
| 1 | 2 redirects, 15 partial responses, one 403 | 983,040 | Stopped before audio verification |
| 2 | 8 redirects, 149 partial responses, one 403 | 9,633,792 | Audio decoded, video failed |
| 3 | 9 redirects across streams, 25 partial responses | 1,605,632 | Both samples decoded |

The first two checks used image `a6ce26d5926d`. For the third, the worker bounded FFmpeg analysis per input, omitted the zero-offset seek and limited loopback buffering to reduce read-ahead. Every check allocated a fresh source session, so the independent effect of the FFmpeg change on the 403 rate is unknown. These were operator invocations, with the automatic queue path tested separately.

Check 3 used image `sha256:af17ac5dc76679000ca59da50830ecac640a4a78ca1cabb770114e2a596785a5` with packaged source digest `76174c7aa498ea633271fed77d30577584099eedc59a869c51c2f516297370f2`. Elapsed time was 120.711 seconds including browser startup, both extractions, transfers, decoding and cleanup. The 120 second limit applies to bootstrap. Peak cgroup memory was 836,272,128 bytes, profile 2,990,235 bytes and staging 498,826 bytes.

| Decoded output | Duration | Bytes | SHA-256 |
| --- | ---: | ---: | --- |
| Audio | 5.007 s | 64,179 | `fb09491fa4a5199bb02d845d4382798bc0f3c27d29b5b4c4adb4435440ca4038` |
| Video with audio | 1.007 s | 434,647 | `72c7c5b1a9e5db57add18a01f0c0dff255291cfbaf04551bc6e4b0cb5c9bd0cc` |

The actual-source checks establish short sample playback. Full-length ingestion, arbitrary video offsets, maximum source size and reliable access across future CDN decisions remain unverified. Subsequent changes normalized stored source aliases and propagated explicit cooldowns from optional providers. They were covered offline. The real-source budget ended with check 3.

## Packaged image

The final Linux check used image `sha256:91051b6fdb1609bc69ffb7fa706f4485a198463771ae097c677f3717415779da` and source digest `76a407025ffe0826fb749757ddfb3fe02b8bb7627461c13bc1e026f6c94ff3d4`. The digest covers the packaged app, scripts and browser helper, with LF line endings. Packaging ran with networking disabled on the previously verified dependency layers and took 457.389 seconds. The minimum free disk during packaging was 3,262,742,528 bytes.

The read-only container ran `uv run --no-sync python -m scripts.verify_worker_image` with networking disabled and the worker code loaded from the image. Chrome DevTools MCP and an authenticated loopback proxy handled two resolutions. Both closed before transfer. The proxy saw zero media requests. The origin and worker each recorded 122,314 direct body bytes across two HTTP 206 responses. The deterministic extractor served a synthetic site. FFmpeg decoded 5.008 seconds of audio and 1 second of video.

The check took 22.793 seconds. Peak cgroup memory was 875,569,152 bytes, profile size 1,634,429 bytes and staging 61,461 bytes. Free disk reached a minimum of 3,262,242,816 bytes. The verifier counted zero remaining session directories or owned processes. Three additional tests against this image passed for Retry-After propagation through optional providers.

## Local processing

A disposable project ingested the hash-checked 5.007 second audio from check 2. The harness supplied that sample at the input boundary, bypassed caption providers, and used in-memory object storage. The ingest handler converted audio to Opus with FFmpeg. The transcribe handler ran faster-whisper small on CPU with a read-only, offline model cache. Both jobs completed and produced 16 timestamped words and exactly one queued analysis job. Peak cgroup memory was 1,394,610,176 bytes. AI analysis requires a dedicated user key. The test stopped at the queued job.

## Regression coverage

The PostgreSQL integration tests use a recording proxy and HTTP origin, pinned extractor subprocess, FFmpeg, and a synthetic browser bootstrap. They cover a metadata success followed by 403 and a fresh successful attempt, three persistent rejections, a terminal 407, expired links, and worker reclaim during a stalled transfer. Assertions cover owner fencing, distinct identities, clean shutdown, and a single continuation. Additional tests exercise a 403 with Retry-After across metadata, captions and transcript fallbacks.

The production migration runner upgraded a disposable 0000–0006 database through 0007 twice. Data preservation, private RLS and repeat execution passed. The component-level browser results and their limits are in [project retry UI verification](2026-12-12-project-retry-ui.md).

## Test results

| Check | Observed outcome |
| --- | --- |
| Python 3.12, full Linux suite | 485 passed in 545.89 seconds including the four MinIO tests |
| TypeScript, all Vitest workspaces | 545 passed in 87 files, one worker, 120 second per-hook and per-test timeouts over the disposable database tunnel |
| Browser runtime on Windows and Linux | 36 passed and one platform-specific skip each, with complementary skips |
| YouTube adapter | 2 passed |
| Deployment workflow tests | 6 passed using PyYAML 6.0.4 |
| Typecheck | 5 successful tasks, all cached |
| Linux production web build | 3 successful tasks, 11 static pages generated, 2 GiB container limit, one build task at a time |
| Migration upgrade and repeat execution | Passed, including preservation and private RLS |
| Ruff and whitespace | Changed Python files and branch diff clean |

The Python harness used the worker's locked environment with hash-verified test dependencies. The first interrupted run yielded incomplete results. Later runs exposed a Compose test reading the next service and a lifecycle scanner missing single-quoted and dynamic object keys. The corrected assertions cover all prefixes and thumbnail independence. FFmpeg and FFprobe test setup timed out under concurrent build load. The final suite reused synthetic fixture bytes, bounded test-only generation and probing at 60 seconds, and ran separately from image builds. The initial web build exited 137 at a 1.5 GiB limit. The successful run constrained Next.js worker count and used 2 GiB.

## Implementation decisions and tradeoffs

| Decision, in execution order | Impact |
| --- | --- |
| Run isolated Linux checks on the authorized VPS after disk cleanup. Use Windows for deterministic helper tests. | Builds compete for I/O. Browser process and cleanup measurements apply to Linux. |
| Resolve through CLIProxy, close the session and fetch each file directly on the VPS. | An IP-bound or expired link can still return 403. Each retry needs a new resolution. |
| Reuse the dependency image after checking its lock and allow 1,800 seconds for a warm build. | Slow layer commits take longer on the VPS. CI must still build from the default base. |
| Limit child RSS to 1.5 GiB, profiles to 32 MiB and staging to 512 MiB. Use locked, hash-verified test packages with the Linux interpreter. | Some inputs exceed capacity. This harness verifies the pinned environment separately from CI installation. |
| Retain the finishing owner on completed parent jobs, clear the lock time and verify the attempt for repeated acknowledgements. | Readers must inspect status and lock time to distinguish completed work from an active claim. |
| Serialize disposable database tests. Increase harness timeouts from 60 seconds for setup and 30 seconds per test to 120 seconds each over SSH. | Hung tests take longer to detect. |
| Persist the private lease before acknowledging browser startup. Keep a separate last-egress fingerprint per worker. | Database failure can stop startup. Migration 0007 adds private state for exclusion after reassignment. |
| Keep signed media in memory and use a direct HTTP client behind a private FFmpeg endpoint. Disable external extractor plugins and use a small structured yt-dlp driver. | The loopback adapter and driver need maintenance when updating dependencies. Formats that require an unsupported token may fail. |
| Replace obsolete argument mocks with local HTTP and FFmpeg tests. Run a separate diagnostic after correcting verifier instrumentation. | Real subprocess tests increase runtime. The extra diagnostic used a paid bootstrap. The three checks above are the final controlled series. |
| Range-check offsets, length and ETag. Retire the global Cobalt and adapter fallbacks. Reduce the trial 8 MiB window to 64 KiB and reuse each validated connection. | Recovery depends on providers sharing the session. Small windows increase sequential request count. |
| Bound redirects at eight, reject loops and carry the selected format's required headers. | Longer redirect chains stop. Format-specific user agents can differ from the browser's. |
| Prepare thumbnails before previews, require verified metadata and finalize immutable uploads under an owner check. Keep a valid private copy if another job wins public cache promotion. | Preview generation can wait for thumbnails. Transcript-only sources can fail. Interrupted or competing uploads can leave unused or duplicate objects. |
| Estimate staging from durations and render overlap before allocation. Use clip-specific immutable precision transcripts with a database pointer and support existing fixed keys. | Conservative limits can reject large batches early. The pointer requires the additive schema upgrade. |
| Exercise the real progress component and CSS with a loopback API fixture. | Live authentication and the full page need separate verification. |
| Check the source configuration and runtime before the first claim. Package the checked sources in a single copy with a bounded build time. Use a synthetic extractor for the offline site. | Configuration errors block even cached work. Packaging takes several minutes. The site-specific check needs a separate real-source run. |
| Limit FFmpeg read-ahead, normalize supported source aliases, scope thumbnails to candidates and honor provider cooldowns. Use a dedicated nightly test secret. | Later provider changes have offline coverage. Cooldowns may extend recovery. The nightly check reports a configuration error until its secret is available. |

## Deployment scope

Cleanup removed the four verified test image tags and the private VPS check directory, including the temporary configuration, exclusion history and media samples. The disposable PostgreSQL, MinIO and test network were removed. A second inspection found zero matching test images, containers, networks or scratch directories. All 15 running container IDs matched the pre-cleanup set. The dependency parent was retained. Free disk measured 4,336,508,928 bytes (4.04 GiB) after cleanup. Rollout capacity depends on the actual release image and staging requirements.

The Linux checks reused the existing worker's locked Python and FFmpeg dependencies. The normalized uv.lock checksum matched `a33d7a48a071ad2786ffc09a25a9fcaf3239ef9811444028d7ca24aaa230ee1d`. The build verified the pinned Chrome archive, Node distribution and npm lock. The test images reported revision `unknown`, so the image IDs and hashes above identify the measured builds. The release workflow sets the tested revision in CI.

The run used isolated builds and disposable databases. The application, historical production job, deployment settings and production schema require a separate rollout. The clean default-base CI build, tested SHA, private secret mount and capacity check remain release gates. Follow the [operations guide](../../operations/browser-source-sessions.md) before rollout.
