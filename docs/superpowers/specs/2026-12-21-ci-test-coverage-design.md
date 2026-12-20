# Klipmatic CI test coverage

Design for approval · 21 December 2026 · Based on `main` at `8d17c2e`.

A developer reviewing a pull request should see whether application logic, service integration, or a database upgrade failed. An affected PR must also prove that a worker update reaches the signed-in editor. Before a release reaches production, its actual images must deliver that update and save a playable MP4 in isolated staging.

## Approaches

| When to exercise Realtime | Trade-off |
| --- | --- |
| **Affected PRs and every release — selected** | An author sees likely regressions before merge. This reuses staging for every release and requires maintaining a list of inputs to the live update path. |
| Every PR and every release | Every change exercises the stack during review, including unrelated changes. This adds image build and service startup time to every PR. |
| Every release | PR checks finish sooner. A broken subscription can reach `main` before staging detects it. |

The selected policy controls the Realtime test. Unit, integration, and migration checks run on every PR, including documentation changes. The release export smoke test runs in staging.

## What appears on a pull request

| Check | Required evidence |
| --- | --- |
| Unit | Existing isolated TypeScript, Node, and Python tests run. Examples include timeline mapping, component behavior, and worker logic exercised with fixtures. |
| Integration | Tests exercise service boundaries, including concurrent job completion on real PostgreSQL and upload, signed download, and deletion against the CI MinIO instance. |
| Database migration | A clean installation and an upgrade from the last successful production release both satisfy the application schema contract. Seeded data survives the upgrade and a retry. |
| Realtime | An affected change delivers a specific worker event to the actual editor. For an unaffected PR the summary records why the check was skipped. |

Inventory the current Vitest, Node, pytest, and deployment-command suites when splitting the existing `test` job. Assign a suite that mixes isolated and service-backed cases to Integration. Compare discovered test IDs on the same revision before and after the split. A required suite that selects zero tests, or skips its service tests because a dependency is missing, fails. Reuse the existing storage job for MinIO. Give concurrent service-backed suites separate databases and object prefixes. Report counts, skips, and reasons per suite. Type checking, the production build, and offline worker-image verification also contribute to the final CI result. [Current CI workflow](../../../.github/workflows/ci.yml)

## Database migration check

1. Select the `production` deployment of `main` with the latest recorded success preceding the CI run's creation time. Query the base repository's GitHub deployment history with read-only access and use the successful Coolify production job's revision. Record the deployment ID, baseline SHA, and candidate SHA. Failed deployments and staging-only runs are ineligible. Verify the deployment SHA against the tested staging revision at promotion so future lookups can use the durable deployment record. For the first rollout, the existing production record and staging receipt supply the same evidence. An unavailable or inconsistent baseline fails with a diagnostic. [Verified baseline deployment](https://api.github.com/repos/raihan-rizky/klipmatic/deployments/8708294100/statuses) · [Matching staging receipt](https://api.github.com/repos/raihan-rizky/klipmatic/actions/runs/50654936426/artifacts)
2. Start two disposable databases with the same production-compatible PostgreSQL bootstrap, including Supabase auth roles and the Realtime publication. On the first, run the candidate's production migration entry point against an empty application schema. On the second, install the baseline revision using its own migrator and SQL, then seed an owner, project, and queued job with known IDs, relationships, and payload.
3. Run the candidate production migrator on the seeded database. Check the records and schema, rerun the migrator, and repeat the assertions. Compare the migration ledger by filename. The production runner deliberately refreshes the row-level security policies and their ledger timestamp. [Production migrator](../../../packages/db/migrate-production.sh) · [Existing seeded upgrade fixture](../../../packages/db/test/upgrade-browser-retry.sh)
4. Compare canonical, sorted definitions of application-owned objects across both databases. Cover columns, types, nullability, defaults, keys, constraints, indexes, application functions and triggers, policies and grants. Exclude generated object IDs and runtime data from this comparison. Independently compare each database with the Drizzle declarations for table and column names, types, nullability, and declared keys. Assert SQL-owned contracts such as owner access, `public.jobs` publication membership, and full replica identity. A missing app-declared column then fails even if both install paths omit it. Report the object, expected definition, and actual difference. [Application schema](../../../packages/db/src/schema.ts) · [Realtime SQL](../../../packages/db/sql/910_realtime.sql)

## Worker-to-editor Realtime test

Use one browser scenario in PR CI and release staging. Create an owned project and a pending layer job with known IDs and a distinctive layer name. Sign in the synthetic owner through the disposable Supabase Auth service and open their project in the existing editor. Wait for its `postgres_changes` subscription to join successfully and the pending layer to appear. The existing recovery fixture provides deterministic model output for the real layer handler in the worker container. [Editor subscription](../../../apps/web/components/hyperframes/useLayerEditor.ts) · [Worker fixture](../../../apps/downloader/scripts/stage_layer_recovery.py)

Pause the editor's two-second polling fallback in this tab and let in-flight reads finish. Hold job-change frames for this fixture while allowing channel acknowledgements and heartbeats. Release the worker to process the layer and finish the job through the normal queue completion path. Capture the terminal `public.jobs` update for this project and job. With that frame held, assert that the job is done in PostgreSQL and the editor still shows the pending layer. Deliver the original terminal frame to the editor's subscription. Require its refresh to display the ready layer with the expected name. Bound each wait and identify the failing phase.

The staging browser currently uses an HTTP loopback proxy. Extend the test transport to forward the specific Realtime WebSocket upgrade through the existing edge and Supabase gateway. The release web bundle contains its build-time public Supabase origin and anon key. Map that expected origin and bootstrap key to the disposable staging equivalents at the browser transport boundary. Preserve the route, owner access token, subscription filters and actual server frames. Reject unexpected destinations. This exercises the release image and the application's own subscription without sending staging traffic to production. [Browser fixture](../../../apps/web/scripts/staged-browser-export.mjs) · [Loopback proxy](../../../apps/web/scripts/stage-loopback-proxy.mjs) · [Browser client](../../../apps/web/lib/supabase/client.ts)

## When the check runs

For PRs, classify the full merge-base-to-head diff, including both paths of a rename and deleted files. Run Realtime if any change touches the database, worker, editor, browser auth, their shared packages, dependency manifests or lockfiles, Docker/Compose, edge or gateway configuration, CI, or the fixtures. Skip only when all changed paths are recognized as independent, such as a documentation-only edit. An unknown path or unresolved diff runs the check. Build the PR merge candidate with disposable credentials and runner-local images. Use the release Compose definitions for the web, worker, Auth, database, Realtime, gateway and their dependencies. Keep the selective decision inside the workflow so every PR receives a final status.

Keep the workflow name `CI`, its path, and a stable final `test` result. Evaluate that result even when a dependency fails. It requires all unconditional checks and a successful Realtime result when selected. For PRs the only accepted skip is an explicit unaffected decision. Push CI runs the unconditional checks. The associated PR run supplies its pre-merge Realtime result, and each release runs Realtime in staging.

GitHub currently reports `main` as unprotected. After the new check has reported, configure a required-status rule for the observed `test` check from GitHub Actions on `main`. This repository setting is necessary to enforce the merge policy and also applies to direct updates according to the repository's bypass settings. [Branch settings](https://api.github.com/repos/raihan-rizky/klipmatic/branches/main) · [GitHub workflow job dependencies](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#jobsjob_idneeds)

For every staging qualification on `candidate-check/**`, `release-check/**`, and `main`, run the same Realtime scenario and the existing browser MP4 export against the published, revision-verified images. Require both probes to produce successful evidence for this candidate and run attempt before emitting a successful staging receipt. Keep the version 2 receipt readable by the installed production trigger. Attach the Realtime result separately, associated with the candidate SHA and run attempt. PR fixtures use local image IDs. Release qualification verifies registry digests. Cleanup runs on failure and cancellation, and diagnostic output contains phases, fixture IDs, and durations. [Release workflow](../../../.github/workflows/coolify.yml) · [Staging qualification](../../../deploy/run-staging-check.sh)

## Acceptance evidence

- A docs-only PR receives all unconditional results and an explained Realtime skip. An editor, shared dependency, renamed migration, or workflow change selects Realtime. A failed, cancelled, or unexpectedly skipped required job prevents a passing final check.
- A missing app-declared column fails even when both databases lack it. An upgrade that loses the seeded job or breaks on the second migration run fails with the baseline revision and first difference.
- With the worker completing successfully, withholding the matching socket update fails the Realtime check. Delivering the update while disabling its editor refresh also fails. The normal case shows the owner's pending layer becoming ready.
- A failed Realtime scenario or MP4 export prevents production qualification even when the other smoke test passes. Reports identify the failing stage without recording session tokens, raw socket payloads, or signed URLs.

The baseline source, stable check name, and use of the existing layer editor are design proposals. Exact suite grouping, browser instrumentation, normalized schema representation, and runner timeouts are implementation choices subject to the evidence above.
