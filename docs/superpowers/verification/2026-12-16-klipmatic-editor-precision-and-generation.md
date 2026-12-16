# Klipmatic editor precision and generation verification

December 16–17, 2026

## Browser and editor

- Chrome exercised the staging export scenario against the compiled editor, fixture object storage, and disposable PostgreSQL 16. The project started with ready text, image, and effect layers and a pending layer.
- **Render ready layers** reserved one browser snapshot containing the edited headline and start frame. The late layer became editable on the timeline after reservation. The saved MP4 used the clicked snapshot, encoded all 300 frames at 1080 × 1920, and played and downloaded through Saved Videos. The server-render job count was zero, and a separate identity received 404 for the file.
- The same Chrome export passed against the final editor source. The local Downloader probe verified the fixture PNG before the browser added it to the composition.
- Chrome also exercised timeline zoom and **Fit**, a one-frame trim with undo, and direct canvas movement with undo. At 320 and 390 px, the generation strip appeared above the preview and the document width matched the viewport.
- Whole-group time moves become available once the group's pending children are resolved. Ready children can move within the group while their siblings generate.

## Generation

- PostgreSQL and web tests cover stage and attempt timestamps, terminal failures, stale checkpoint rejection, manual takeover, group removal, concurrent prompts, owner isolation, and recovery of a run while the scene sequence stays fixed. The ETA fixtures exercise the threshold between 19 and 20 comparable successful runs.
- The final review checks cover a timeout after the last publication, a failure before plan acceptance, repeated retry requests, and an effect whose target failed. Retrying the target reuses the prepared effect. Both worker exceptions and database timeouts use the same settlement rules.
- The targeted PostgreSQL and editor suites passed 30 tests. The focused Downloader suites passed 46 tests, including incremental publication, scoped asset filtering and fixed effect targets, lease handling, and preservation of fields outside the generated patch.
- A synthetic 20-layer text composition reduced the add request from 11,948 to 1,408 UTF-8 bytes and the edit request from 12,287 to 1,553 bytes. A live provider latency comparison is pending.

## Local checks

- Repository typecheck, 39 deployment unit tests, the two YouTube adapter tests, staging shell syntax, and browser smoke bundling passed. The Downloader browser runtime passed 36 tests, with one skipped.
- The final full Vitest run passed 676 of 677 tests. The existing 900-frame cadence test reached the five-second timeout in the full run. All four encoding tests passed in isolation with the default timeout, and the 900-frame case finished in 3.4 seconds.
- The broad Downloader run on Windows recorded 465 passed, 29 failed, 42 setup errors, and five skipped. Linux-only source-session cases failed on Windows. Three failures also reproduced against the baseline, including browser IPC startup, browser retry, and process renewal supervision. The fixture tests used Python 3.14 and disposable PostgreSQL 16. A subagent installed `boto3` into the machine's Python 3.14 environment to run tests.
- Next.js compiled and finished type validation. The Windows standalone trace copy then returned EPERM when creating dependency symlinks. The local browser smoke ran using the compiled app. Linux staging and CI qualification are pending.
