# Browser runtime capability check — 12 December 2026

Status: **Task 1 capability gates passed, including the final image and direct VPS audio sample; pipeline integration pending**. Work is isolated on `codex/fresh-browser-proxy-retry`. No production deployment or job replay has been performed.

## Transfer contract

Each source attempt gets a fresh browser profile and a fresh verified CLIProxy sticky lease. Source access and link resolution use that lease. The browser and relay must finish closing before media transfer starts through an explicit direct VPS connection. A direct HTTP 403 is reported without falling back to paid proxy media transfer. Each retry must resolve new private URLs in a new source session.

The relay rejects YouTube media CDN connections locally, while permitting the manifest host for link resolution. This also prevents page autoplay from consuming proxy media traffic. Signed URLs, cookies, credentials and raw provider diagnostics are excluded from reports.

## Locked runtime

| Component | Version |
| --- | --- |
| Node | 24.23.0 |
| Chrome for Testing, Linux x64 | 159.0.8154.59 |
| Chrome DevTools MCP | 1.16.0 |
| proxy-chain | 3.0.4 |
| youtubei.js | 14.0.0 |
| undici | 6.29.2 |

Chrome archive SHA256: `90a50ae501264dcba9ebacf3986475a8ca4fc42c455d06e431da85bea4cca423`. The Docker build verified this digest. Package versions and the browser URL/checksum are recorded in `browser-runtime/runtime-lock.json` and `package-lock.json`; dependencies are installed at build time.

## Evidence collected

- The authenticated CLIProxy generator was inspected through Chrome DevTools MCP. It provided sticky mode, an eight-character session ID and a 30-minute duration. Credential syntax came from the account generator. The configuration is stored outside version control and is not reproduced here.
- Two actual account leases were individually stable and had distinct egress fingerprints. This probe ran on Windows; it does not prove Linux browser or media success.
- The deterministic helper suite passed 33 tests on Windows (one Linux-only test skipped). It covers fresh profiles/leases, exclusion and allocation limits, 407 handling (including CONNECT), egress changes, cookie isolation, cancellation, awaited repeated close, protocol redaction, explicit direct transfer, direct 403 without proxy fallback, bounded CDN redirects, and retention of profiles when browser termination fails.
- A CONNECT test verified that upstream proxy authorization never reaches the tunneled origin. The CDN restriction test first failed, then passed with a locally generated 403 and zero upstream media tunnels.
- A separate Linux subprocess test reproduced a detached browser group left alive after an MCP crash. Cleanup now identifies the exact profile and executable, and rechecks process start time/group/session before signaling. Linux transport tests passed 3/3, with the Windows-only platform-rejection test skipped. This test uses a subprocess fixture, not Chrome.
- Real Chrome launch is deliberately Linux-only. Windows supports deterministic tests and account lease probes.
- Actual Linux Chrome/MCP passed the local fixture: two profiles, distinct egress, HttpOnly cookie and UA handoff after source closure, and zero remaining Chrome processes. A second fixture with an indefinitely stalled image reproduced `source_navigation` timeout. Giving MCP's nested navigation waits room inside the outer deadline made it pass in 55.785 seconds, with peak cgroup memory 641,609,728 bytes and profile size 1,467,935 bytes. The earlier successful normal fixture peaked at 644,952,064 bytes. Summed process RSS includes shared pages repeatedly and is not the cgroup memory budget.
- Initial actual-account probes failed before media resolution. The second identified source-navigation timeout and left eight detached Chrome processes inside the isolated test container; container teardown removed them. Its source relay received 417,526 bytes and sent 35,992 bytes, with no upstream media tunnels. The subsequent stalled-resource timeout test confirmed zero surviving Chrome processes after the cleanup fix.
- A stalled cookie HEAD response and a busy page with more than 100 network requests each exposed separate bootstrap defects in regression tests. The HEAD now aborts after three seconds while its outgoing request headers remain inspectable; the filtered request list includes the later HEAD, preserving HttpOnly cookies. Both regressions passed after the fixes.

## Actual account and direct media evidence

`cliproxy-direct-6` completed two fresh Linux browser sessions with distinct verified egress. yt-dlp resolved a private media URL through the first source lease. After closing its browser and relay, the VPS received a direct HTTP 302. Cleanup left zero Chrome processes. Peak cgroup memory was 674,963,456 bytes; the largest profile was 2,481,883 bytes.

After adding bounded redirect handling, `cliproxy-direct-7` fetched **65,536 bytes of `audio/webm`, HTTP 206**, directly from the VPS after source closure. Three HTTP 302 redirects led to that response; no main-file transfer went through CLIProxy. The sampled bytes had SHA256 `a8ff02e3f0276d37915aad7008286ab0e301806795194004f1f7a4e9e71a98fb`. The generated URL contained an IP parameter included in its signature parameters, but this particular direct transfer succeeded; the parameter alone must not be used to infer an IP-switch failure.

This was a bounded sample, not a full-file download, decoded clip, or completed production job. The second session in that run failed proxy verification, so the overall verifier exited 1 despite a successful media result. Transient lease/tunnel failures remain real cases for the planned bounded retry policy.

The media-success run received 1,593,419 upstream proxy bytes and sent 47,647 bytes during the successful source session. It recorded zero upstream media tunnels and zero Chrome processes after cleanup. Peak cgroup memory was **801,513,472 bytes**, summed process RSS **1,388,048,384 bytes** (shared pages counted repeatedly), largest profile **2,604,605 bytes**, elapsed **119.015 seconds** including the failed second session.

Those preliminary checks used system-runtime layer `ad5a47a1ca6c` with current source mounted read-only. The final image results below supersede that packaging limitation.

## VPS build constraints and provenance

The user explicitly authorized testing/building through `ssh pos-vps`, after disk cleanup. Existing services, databases and volumes were preserved. Cleanup removed only verified unreferenced image tags and this check's abandoned build layers, without forcing removal.

Builds use a 1 GiB memory limit, no additional swap allowance, reduced CPU shares, and a 1 GiB free-disk abort floor. The initial cold build failed DNS on Docker's default bridge. Host-network builds resolved the registry; the existing worker network separately passed DNS resolution. No Docker daemon, firewall or network configuration was changed.

The second build was stopped by the capacity guard at about 1.05 GB free, before completion. Its unreferenced cold-build chain was removed, recovering about 4.19 GB free.

For the third build, the `WORKER_BASE` argument reuses the existing worker's installed Python dependencies. Its default remains `ghcr.io/astral-sh/uv:python3.12-bookworm-slim` for clean builds. The existing worker and worktree lockfiles are identical after CRLF normalization:

`a33d7a48a071ad2786ffc09a25a9fcaf3239ef9811444028d7ca24aaa230ee1d`

Test parent image: `sha256:7e33dad81b885b8fd45a3d59a87b3830c74cf4f809be5239d1e243a4e3712940`, from worker tag `8545ea00fed5c822bd9be86d0a9733974e82d11d`.

This derived build cannot substitute for a clean CI build before rollout. Preliminary tests may mount current helper files while the image finishes; the final gate must rebuild and test the exact final image without source overrides.

Build attempts three and four hit their 1,200/1,800-second deadlines. Attempt four reached the face-detector smoke step with at least 3,236,876,288 bytes free. Neither attempt completed a final worker image. The preliminary browser fixtures used derived system-runtime layer `ad5a47a1ca6c` with current helper files mounted read-only.

The fifth build completed in **1,177 seconds**, exit 0, with minimum free disk **3,277,279,232 bytes** and no capacity abort. The existing face-detector smoke also exited 0. Source bundle SHA256: `5befc4da3d167d060cf615e5e1028d9ec35fbfe71591142e2b167d5219141bb0`.

Final image: `klipmatic-browser-runtime:check`, ID `sha256:6a50caa568c5bd52d3a027149a2611141e44b53109502d6b18c31696bce1f7c3`, reported image size **837,995,735 bytes**. Both final checks ran this image **without source mounts**, with read-only root, cap-drop ALL, no-new-privileges, 1 GiB memory/no extra swap, 0.75 CPU, 256 PIDs and a 256 MiB `/tmp` tmpfs. Root Chrome used the explicit `BROWSER_ALLOW_NO_SANDBOX=1` setting inside that container; host/browser security settings were not changed.

- `final-image-local`: **exit 0**, including the indefinitely stalled resource. Two profiles and distinct egress, HttpOnly cookie/UA handoff, zero remaining Chrome. Peak cgroup 648,835,072 bytes; summed RSS 1,114,636,288 bytes; profile 1,466,494 bytes; 63.504 seconds.
- `final-image-account-1`: **exit 0**. Two fresh, distinct verified CLIProxy egress identities. First session resolved `srREmJr8BwI`, then closed browser/relay before direct transfer. One direct HTTP 302 led to **HTTP 206, 65,536 audio/webm bytes**, with the same sample digest above. Zero remaining Chrome processes. Peak cgroup **903,663,616 bytes**; summed RSS **1,417,850,880 bytes**; profile **2,617,077 bytes**; **106.634 seconds**. The two source sessions received 1,601,877 and 584,707 proxy bytes, and sent 55,641 and 39,373 bytes. Both recorded zero upstream media tunnels. Cookie/UA extraction was directly asserted by the local fixture; the account verifier's cookie assertion flag is not applicable to that mode.
- The full Linux helper suite passed **33 tests**, with one Windows-only test skipped, in 49.986 seconds. Windows passed 33 applicable tests, with the Linux-only detached-process test skipped. The Linux crash test also verified that a similarly named unrelated browser profile survives cleanup.

## Capability gate results

| Gate | Current result |
| --- | --- |
| Complete worker image build | Passed for the documented dependency-reuse parent; clean CI build still required before rollout |
| Actual Linux Chrome through MCP and a local proxy | Passed in final image, including stalled-resource regression |
| HttpOnly cookie/UA handoff, distinct browser egress and complete cleanup | Passed in final image |
| Actual-account browser sessions in Linux | Passed: two fresh distinct verified sessions in final image |
| Resolve `srREmJr8BwI`, close source, fetch at most 64 KiB directly from VPS | Passed in final image: 206, 65,536 audio/webm bytes, one direct redirect |
| Measured peak RSS, cgroup memory, profile size and proxy traffic | Recorded above |

Task 3 budgets: bootstrap 120 seconds; at most one browser per worker; heartbeat at most 15 seconds; owned browser/helper process-tree RSS ceiling **1.5 GiB**; profile ceiling **32 MiB**; per-attempt staging ceiling **512 MiB**; operating free-disk reserve **1 GiB**. RSS is deliberately distinct from cgroup memory because summed RSS counts shared pages repeatedly. The staging value is a conservative operational ceiling, not a claim that the 64 KiB probe measured full-video requirements; exceeding it must fail with `RESOURCE_LIMIT`. Whole-worker memory and full pipeline behavior still require Task 8 integration validation. Rollout requires at least 3 GiB or the larger measured pull/unpack/staging requirement.

Two synthetic Windows smoke profiles remain because automatic approval review rejected their recursive deletion with `blocked by policy`. No alternate deletion mechanism was used. They are unrelated to the CLIProxy credential file.
