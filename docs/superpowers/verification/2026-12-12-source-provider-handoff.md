# Source provider and direct media handoff verification

This is isolated development verification on the user-authorized `pos-vps`, not a deployment or production-job replay. No account credentials, cookie contents, egress addresses or signed URLs are included.

The candidate implementation resolves media using the active browser/CLIProxy context, copies private transfer headers, then closes the browser and relay. The VPS transfers media directly. It never reopens the proxy to download the main file.

## Deterministic evidence

- Real pinned yt-dlp and FFmpeg against recording HTTP source/proxy fixtures verify source egress, cookies and browser identity, followed by direct audio/video transfer after source closure.
- Direct transfer verifies bounded, contiguous byte ranges, total length and ETag, reuses its private direct connection, and removes partial output on rejection or corruption.
- Redirects are limited to the same origin or HTTPS Googlevideo CDN hosts. Credentials are stripped on origin changes; cycles and chains beyond eight redirects fail.
- Signed-link expiry and cancellation interrupt stalled reads. Adapter shutdown joins request threads instead of leaving them behind after FFmpeg exits.
- Source 429/Retry-After reaches the queue policy without a second metadata provider request. Proxy authentication, extraction errors and HTTP blocks retain distinct sanitized categories.
- The first full worker run after adapting old callers passed **383 tests**, with **4 MinIO integration skips**, in 307.82 seconds. Subsequent direct-transfer regressions and final suite results are recorded below; this earlier count does not cover later changes.
- The full Linux Node helper suite passed **36 tests**, with one expected platform skip. Changed Python files pass the repository Ruff configuration.

## Actual account investigation

All runs use source-mounted candidate code over image `sha256:6a50caa568c5bd52d3a027149a2611141e44b53109502d6b18c31696bce1f7c3`. They are not final-image proofs. Source: `srREmJr8BwI`. Containers have no published ports, read-only root, bounded memory/CPU/PIDs, private config mounted read-only and an operating disk reserve. Production services remain running.

| Check | Observed result |
| --- | --- |
| First two account checks | Media resolved; source browser/relay closed; initial direct stream failed. Zero remaining helper processes/session directories. |
| Corrected diagnostic | Open-ended range reached the three-redirect guard. A 64 KiB request on the same handoff returned HTTP 206 and 65,536 bytes. |
| 8 MiB bounded range | HTTP 403; same-link 64 KiB comparison returned HTTP 206. |
| 64 KiB with original redirect guard | Initial stream exceeded three redirects. Comparisons at offsets 0 and 65,536 each returned 65,536 bytes/206; offset 1,048,576 returned 403. |
| Final 64 KiB stream with validated redirects and format headers | PASS: direct VPS transfer produced 38,104 bytes of playable audio, duration 3.007 seconds; FFmpeg exited 0. Browser/relay closure was verified before transfer. |

An instrumentation-only run was invalid because a diagnostic subclass replacement interfered with Python's HTTPS superclass lookup. Its TypeError is not evidence about the production transfer implementation. The corrected probe instruments methods without replacing those classes.

The final account check completed in 100.459 seconds, with seven HTTP 206 responses and one allowed CDN redirect. It read 425,984 direct media bytes; the decoded output SHA-256 was `989dfe0c760314706ef61c69e7c98e9bcdb9aef59e3d2a229a301c74dbdfdad8`. Peak cgroup memory was 695,635,968 bytes, maximum measured profile size 2,114,259 bytes, and staging 38,104 bytes. Cleanup left zero helper processes and zero session directories. The source relay refused connections before media transfer began, so these main-media requests could not use it.

The final provider/direct-transfer regression suites passed **37 tests** in 94.01 seconds. The final full worker suite passed **395 tests**, with **4 MinIO integration skips**, in 353.51 seconds. This proves a short decoded audio sample on the original failing source, not a complete long video or production pipeline recovery. The clean default-base CI build and unmounted final-image checks remain rollout requirements.
